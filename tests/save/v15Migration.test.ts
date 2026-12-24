import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../src/data/industries';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { addVehicle, findTruckMirror, getFleetFromGameState, validateFleetState } from '../../src/sim/fleet/state';
import { migrateSave } from '../../src/sim/save/migrate';
import { CURRENT_SAVE_VERSION } from '../../src/sim/save/schema';
import { migrateV14ToV15 } from '../../src/sim/save/v15';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TruckState } from '../../src/sim/types';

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

interface PlayedV14 {
  raw: Record<string, unknown>;
  cargoId: string;
  stationId: number;
}

// A v14 save with a legacy truck that carries cargo on an active order at a producer stop.
function buildPlayedV14(): PlayedV14 {
  const sim = Simulation.newGame(SEED);
  let spot: { stationId: number; cargoId: string; stationTile: { x: number; y: number } } | null = null;
  for (let y = 1; y < sim.size && !spot; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (type.kind !== 'producer' || !type.outputCargoId) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      if (!sim.buildRoad(x, y - 1).ok) continue;
      if (!sim.buyTruck(x, y - 1).ok) continue;
      const station = sim.stationAt(x, y);
      if (!station) continue;
      spot = { stationId: station.id, cargoId: type.outputCargoId, stationTile: { x: station.tile.x, y: station.tile.y } };
      break;
    }
  }
  if (!spot) throw new Error('No producer stop spot found');
  const raw = JSON.parse(JSON.stringify(sim.state)) as Record<string, unknown>;
  raw.version = 14;
  const truck = raw.truck as Record<string, unknown>;
  const orderId = raw.nextId as number;
  truck.orders = [
    {
      id: orderId,
      stopId: spot.stationId,
      tile: { x: spot.stationTile.x, y: spot.stationTile.y },
      load: 'full',
      status: 'active',
      ghostTicks: 0,
    },
  ];
  truck.currentOrder = 0;
  truck.status = 'dwelling';
  truck.dwellTicks = 4;
  truck.dwellReason = 'dwell';
  truck.cargo = { typeId: spot.cargoId, amount: 2 };
  raw.nextId = orderId + 1;
  return { raw, cargoId: spot.cargoId, stationId: spot.stationId };
}

function withoutFleet(raw: Record<string, unknown>): Record<string, unknown> {
  return { ...raw, vehicles: [], routes: [], groups: [] };
}

// A v14 save with no legacy truck and only the given fleet trucks, each on its own road tile.
function fleetOnlyV14(vehicles: ReadonlyArray<{ name: string; typeId: string }>): Record<string, unknown> {
  const sim = Simulation.newGame(SEED);
  const tiles: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < sim.size && tiles.length < vehicles.length; y++) {
    for (let x = 0; x < sim.size && tiles.length < vehicles.length; x++) {
      if (!isFreeLand(sim, x, y)) continue;
      if (!sim.buildRoad(x, y).ok) continue;
      tiles.push({ x, y });
    }
  }
  if (tiles.length < vehicles.length) throw new Error('No road tiles for the fleet');
  const fleet = getFleetFromGameState(sim.state);
  for (let i = 0; i < vehicles.length; i++) {
    addVehicle(
      fleet,
      { name: vehicles[i]!.name, transport: 'truck', typeId: vehicles[i]!.typeId, tile: tiles[i]! },
      () => sim.state.nextId++,
    );
  }
  const raw = JSON.parse(JSON.stringify(sim.state)) as Record<string, unknown>;
  raw.version = 14;
  if (raw.truck !== null) throw new Error('Fleet-only fixture must have no legacy truck');
  return raw;
}

describe('FLT-062 save v15 legacy truck migration', () => {
  test('SAVE_VERSION and CURRENT_SAVE_VERSION are 15', () => {
    expect(SAVE_VERSION).toBe(15);
    expect(CURRENT_SAVE_VERSION).toBe(15);
    expect(CURRENT_KEY).toBe('tycoon3d.save.v15');
  });

  test('a v14 save with a legacy truck and no fleet vehicle becomes one fleet truck and drops the field', () => {
    const played = buildPlayedV14();
    const raw = withoutFleet(played.raw);
    const before = JSON.stringify(raw);

    const migrated = migrateV14ToV15(raw) as Record<string, unknown>;
    expect(migrated.version).toBe(15);
    expect('truck' in migrated).toBe(false);
    expect(JSON.stringify(raw)).toBe(before);

    const state = validateGameState(raw);
    expect(state).not.toBeNull();
    if (!state) return;
    expect(state.version).toBe(15);
    expect('truck' in state).toBe(false);
    expect(state.vehicles.length).toBe(1);
    expect(state.routes.length).toBe(1);
    expect(state.groups.length).toBe(1);
    expect(JSON.stringify(validateGameState(JSON.parse(before)))).toBe(JSON.stringify(state));

    const vehicle = state.vehicles[0]!;
    const route = state.routes[0]!;
    const group = state.groups[0]!;
    expect(vehicle.transport).toBe('truck');
    expect(vehicle.name).toBe('Truck 1');
    expect(vehicle.status).toBe('dwelling');
    expect(vehicle.dwellTicks).toBe(4);
    expect(vehicle.dwellReason).toBe('dwell');
    expect(vehicle.currentOrder).toBe(0);
    expect(vehicle.units.length).toBe(1);
    expect(vehicle.units[0]!.typeId).toBe(vehicle.typeId);
    expect(vehicle.units[0]!.cargo).toEqual({ typeId: played.cargoId, amount: 2 });
    expect(route.transport).toBe('truck');
    expect(route.groupId).toBe(group.id);
    expect(route.orders.length).toBe(1);
    expect(route.orders[0]!.stopId).toBe(played.stationId);
    expect(route.orders[0]!.load).toBe('full');
    expect(route.orders[0]!.status).toBe('active');
    expect(vehicle.routeId).toBe(route.id);
    expect(vehicle.groupId).toBe(group.id);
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
    expect(validateFleetState(getFleetFromGameState(state), state.mapSize)).not.toBeNull();
  });

  test('a matching fleet truck is kept and not duplicated', () => {
    const played = buildPlayedV14();
    const raw = played.raw;
    const originalVehicles = raw.vehicles as Array<Record<string, unknown>>;
    expect(originalVehicles.length).toBe(1);
    const originalVehicleId = originalVehicles[0]!.id;
    const originalRouteId = (raw.routes as Array<Record<string, unknown>>)[0]!.id;
    const originalNextId = raw.nextId;

    const state = validateGameState(raw);
    expect(state).not.toBeNull();
    if (!state) return;
    expect('truck' in state).toBe(false);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0]!.id).toBe(originalVehicleId);
    expect(state.routes.length).toBe(1);
    expect(state.routes[0]!.id).toBe(originalRouteId);
    expect(state.groups.length).toBe(1);
    expect(state.nextId).toBe(originalNextId as number);
  });

  test('a v14 save with truck null only drops the legacy field', () => {
    const raw = JSON.parse(JSON.stringify(Simulation.newGame(SEED).state)) as Record<string, unknown>;
    raw.version = 14;
    expect(raw.truck).toBeNull();
    const before = JSON.stringify(raw);

    const migrated = migrateV14ToV15(raw) as Record<string, unknown>;
    expect(migrated.version).toBe(15);
    expect('truck' in migrated).toBe(false);
    expect(JSON.stringify(raw)).toBe(before);

    const state = validateGameState(raw);
    expect(state).not.toBeNull();
    if (!state) return;
    expect(state.version).toBe(15);
    expect('truck' in state).toBe(false);
    expect(state.vehicles).toEqual([]);
    expect(state.routes).toEqual([]);
    expect(state.groups).toEqual([]);
  });

  test('an invalid legacy truck or invalid v14 save is rejected', () => {
    const played = buildPlayedV14();
    const badTruck = withoutFleet(played.raw);
    (badTruck.truck as Record<string, unknown>).typeId = 'no_such_truck';
    expect(validateGameState(badTruck)).toBeNull();
    expect(migrateSave(badTruck)).toBeNull();
    expect(() => migrateV14ToV15(badTruck)).toThrow();

    const truckAsText = withoutFleet(played.raw);
    truckAsText.truck = 'truck';
    expect(validateGameState(truckAsText)).toBeNull();
    expect(migrateSave(truckAsText)).toBeNull();

    expect(validateGameState({ version: 14, mapSize: 4 })).toBeNull();
    expect(migrateSave({ version: 14, mapSize: 4 })).toBeNull();
    expect(() => migrateV14ToV15({ version: 14, mapSize: 4 })).toThrow();
  });

  test('migrated v15 saves round-trip through save and load without the legacy field', () => {
    const played = buildPlayedV14();
    const state = validateGameState(withoutFleet(played.raw));
    if (!state) throw new Error('v14 fixture was rejected');
    const storage = installMemoryStorage();
    try {
      expect(saveGame(state)).toEqual({ ok: true });
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(15);
      expect('truck' in loaded.state).toBe(false);
      expect(loaded.state).toEqual(state);
      expect(loaded.state.vehicles[0]!.units[0]!.cargo).toEqual({ typeId: played.cargoId, amount: 2 });
      expect(validateGameState(loaded.state)).not.toBeNull();
      expect(JSON.stringify(loaded.state)).toBe(JSON.stringify(state));
    } finally {
      storage.restore();
    }
  });

  test('a live v15 save with a valid legacy truck still validates and round-trips', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      let built = false;
      for (let y = 0; y < sim.size && !built; y++) {
        for (let x = 0; x + 1 < sim.size; x++) {
          if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x + 1, y)) continue;
          if (!sim.buildRoad(x, y).ok || !sim.buildRoad(x + 1, y).ok) continue;
          if (!sim.buyTruck(x, y).ok) continue;
          built = true;
          break;
        }
      }
      expect(built).toBe(true);
      const live = sim.state;
      expect(live.version).toBe(15);
      expect(live.truck).not.toBeNull();
      expect(saveGame(live)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(15);
      expect(loaded.state.truck).not.toBeNull();
      expect(loaded.state.truck?.name).toBe(live.truck?.name);
      expect(loaded.state).toEqual(JSON.parse(JSON.stringify(live)) as GameState);
    } finally {
      storage.restore();
    }
  });

  test('loading a migrated v15 save rebuilds the live legacy truck view from the fleet', () => {
    const played = buildPlayedV14();
    const state = validateGameState(withoutFleet(played.raw));
    if (!state) throw new Error('v14 fixture was rejected');
    expect('truck' in state).toBe(false);

    const restored = Simulation.newGame(SEED + 1);
    restored.loadState(state);
    expect(restored.state.version).toBe(15);
    const view = restored.state.truck as TruckState | null;
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.name).toBe('Truck 1');
    expect(view.cargo).toEqual({ typeId: played.cargoId, amount: 2 });
    expect(view.orders.length).toBe(1);
    expect(view.orders[0]!.stopId).toBe(played.stationId);
    const mirror = findTruckMirror(restored.state);
    expect(mirror).not.toBeNull();
    expect(mirror?.id).toBe(state.vehicles[0]!.id);
    expect(validateGameState(JSON.parse(JSON.stringify(restored.state)))).not.toBeNull();
    restored.tick();
    expect(restored.state.truck).not.toBeNull();
  });

  test('a v14 save with truck null and a stage 2 truck loads fleet-only without a legacy view', () => {
    const raw = fleetOnlyV14([{ name: 'Road Hauler 1', typeId: 'road_hauler' }]);
    const state = validateGameState(raw);
    if (!state) throw new Error('stage 2 truck fixture was rejected');
    expect(state.version).toBe(15);
    expect('truck' in state).toBe(false);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0]!.typeId).toBe('road_hauler');

    const restored = Simulation.newGame(SEED + 1);
    restored.loadState(state);
    expect(restored.state.truck).toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(restored.state)))).not.toBeNull();

    const storage = installMemoryStorage();
    try {
      expect(saveGame(restored.state)).toEqual({ ok: true });
    } finally {
      storage.restore();
    }
  });

  test('a v14 save with truck null and one stage 1 truck projects the legacy view after load', () => {
    const raw = fleetOnlyV14([{ name: 'Small Truck 1', typeId: 'small_truck' }]);
    const state = validateGameState(raw);
    if (!state) throw new Error('stage 1 truck fixture was rejected');
    expect('truck' in state).toBe(false);
    const vehicleId = state.vehicles[0]!.id;

    const restored = Simulation.newGame(SEED + 1);
    restored.loadState(state);
    const view = restored.state.truck as TruckState | null;
    expect(view).not.toBeNull();
    expect(view?.name).toBe('Small Truck 1');
    expect(findTruckMirror(restored.state)?.id).toBe(vehicleId);
    expect(validateGameState(JSON.parse(JSON.stringify(restored.state)))).not.toBeNull();

    const storage = installMemoryStorage();
    try {
      expect(saveGame(restored.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) expect(loaded.state.truck?.name).toBe('Small Truck 1');
    } finally {
      storage.restore();
    }
  });

  test('a v14 save with truck null and two fleet trucks stays fleet-only after load', () => {
    const raw = fleetOnlyV14([
      { name: 'Small Truck 1', typeId: 'small_truck' },
      { name: 'Small Truck 2', typeId: 'small_truck' },
    ]);
    const state = validateGameState(raw);
    if (!state) throw new Error('two-truck fixture was rejected');
    expect(state.vehicles.length).toBe(2);

    const restored = Simulation.newGame(SEED + 1);
    restored.loadState(state);
    expect(restored.state.truck).toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(restored.state)))).not.toBeNull();

    const storage = installMemoryStorage();
    try {
      expect(saveGame(restored.state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) expect(loaded.state.truck).toBeNull();
    } finally {
      storage.restore();
    }
  });
});
