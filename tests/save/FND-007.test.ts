import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { createCompanyLivery } from '../../src/data/vehicles/liveries';
import { hasSave, loadGame, saveGame, validateGameState } from '../../src/save';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord, TownState } from '../../src/sim/types';

const SEED = 2024;
const CURRENT_KEY = 'tycoon3d.save.v15';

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

// A played state with roads, a truck, a depot, a stop and an order on that stop.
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

function cloneRaw(state: GameState): Record<string, unknown> {
  return JSON.parse(JSON.stringify(state)) as Record<string, unknown>;
}

// Strip the v8 fields to get a v7 save from a current state.
function toV7(state: GameState): Record<string, unknown> {
  const raw = cloneRaw(state);
  delete raw.company;
  delete raw.vehicles;
  delete raw.routes;
  delete raw.groups;
  delete raw.unlocks;
  delete raw.ledger;
  raw.version = 7;
  return raw;
}

// v6 towns only hold id, name and center tile.
function toV6(state: GameState): Record<string, unknown> {
  const raw = toV7(state);
  raw.towns = (raw.towns as Array<Record<string, unknown>>).map((t) => ({
    id: t.id,
    name: t.name,
    tile: t.tile,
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

describe('FND-007 save v11', () => {
  test('save key is tycoon3d.save.v15 and v11 round-trips company, vehicles, routes, groups, unlocks and ledger', () => {
    const storage = installMemoryStorage();
    try {
      expect(SAVE_VERSION).toBe(15);
      const sim = buildPlayedGame(SEED);
      const migrated = validateGameState(toV7(sim.state));
      expect(migrated).not.toBeNull();
      if (!migrated) return;

      // Populate every v8-only field, then round-trip through localStorage.
      migrated.company.name = 'Test Transport';
      migrated.company.cash = migrated.money;
      migrated.company.stats.deliveries = 3;
      migrated.unlocks.unlockedTypeIds.push('small_truck');
      migrated.unlocks.milestones.deliveries = 3;
      const ledgerId = migrated.nextId++;
      migrated.ledger.push({
        id: ledgerId,
        day: migrated.day,
        category: 'delivery',
        amount: 120,
        refId: null,
        note: 'Grain run',
      });
      expect(validateGameState(migrated)).not.toBeNull();

      expect(saveGame(migrated).ok).toBe(true);
      expect(storage.store.has(CURRENT_KEY)).toBe(true);
      expect(hasSave()).toBe(true);

      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(15);
      expect(loaded.state).toEqual(migrated);
      expect(loaded.state.company).toEqual({
        id: 1,
        name: 'Test Transport',
        cash: sim.state.money,
        debt: 0,
        stats: { deliveries: 3 },
        livery: createCompanyLivery('company_red'),
      });
      expect(loaded.state.vehicles.length).toBe(1);
      expect(loaded.state.vehicles[0].transport).toBe('truck');
      expect(loaded.state.vehicles[0].typeId).toBe(sim.state.truck?.typeId ?? '');
      expect(loaded.state.vehicles[0].units[0].typeId).toBe(sim.state.truck?.typeId ?? '');
      expect(loaded.state.routes.length).toBe(1);
      expect(loaded.state.routes[0].orders.length).toBe(sim.state.truck?.orders.length ?? 0);
      expect(loaded.state.groups.length).toBe(1);
      expect(loaded.state.groups[0].vehicleIds).toEqual([loaded.state.vehicles[0].id]);
      expect(loaded.state.unlocks.unlockedTypeIds).toEqual(['small_truck']);
      expect(loaded.state.unlocks.milestones).toEqual({ deliveries: 3 });
      expect(loaded.state.ledger).toEqual([
        { id: ledgerId, day: 0, category: 'delivery', amount: 120, refId: null, note: 'Grain run' },
      ]);
    } finally {
      storage.restore();
    }
  });

  test('v7 saves migrate to v11 without losing roads, industries, towns, depots, stops, orders or money', () => {
    const storage = installMemoryStorage();
    try {
      const sim = buildPlayedGame(SEED);
      const v7 = toV7(sim.state);
      const state = validateGameState(v7);
      expect(state).not.toBeNull();
      if (!state) return;

      expect(state.version).toBe(15);
      expect(state.roads).toEqual(sim.state.roads);
      expect(state.industries).toEqual(sim.state.industries);
      expect(state.towns).toEqual(sim.state.towns);
      expect(state.depots).toEqual(sim.state.depots);
      expect(state.stations).toEqual(sim.state.stations);
      expect(state.money).toBe(sim.state.money);
      expect('truck' in state).toBe(false);
      expect(state.buildSpend).toBe(sim.state.buildSpend);
      expect(state.day).toBe(sim.state.day);
      expect(state.tickInDay).toBe(sim.state.tickInDay);

      const truck = sim.state.truck;
      expect(truck).not.toBeNull();
      if (!truck) return;
      expect(state.vehicles.length).toBe(1);
      const vehicle = state.vehicles[0];
      expect(vehicle.name).toBe(truck.name);
      expect(vehicle.transport).toBe('truck');
      expect(vehicle.typeId).toBe(truck.typeId);
      expect(vehicle.tile).toEqual(truck.tile);
      expect(vehicle.status).toBe(truck.status);
      expect(vehicle.units.length).toBe(1);
      expect(vehicle.units[0].typeId).toBe(truck.typeId);
      expect(vehicle.units[0].cargo).toEqual(truck.cargo);
      expect(state.routes.length).toBe(1);
      expect(state.routes[0].transport).toBe('truck');
      expect(state.routes[0].orders.map((o) => o.stopId)).toEqual(truck.orders.map((o) => o.stopId));
      expect(state.routes[0].orders.map((o) => o.tile)).toEqual(truck.orders.map((o) => o.tile));
      expect(state.routes[0].orders.map((o) => o.load)).toEqual(truck.orders.map((o) => o.load));
      expect(state.routes[0].orders.map((o) => o.status)).toEqual(truck.orders.map((o) => o.status));
      expect(vehicle.routeId).toBe(state.routes[0].id);
      expect(state.groups.length).toBe(1);
      expect(state.groups[0].routeIds).toEqual([state.routes[0].id]);
      expect(state.groups[0].vehicleIds).toEqual([vehicle.id]);
      expect(vehicle.groupId).toBe(state.groups[0].id);
      expect(state.company.cash).toBe(sim.state.money);
      expect(state.company.debt).toBe(0);
      expect(state.unlocks).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });
      expect(state.ledger).toEqual([]);
      expect(state.nextId).toBeGreaterThan(sim.state.nextId);

      // All allocated ids stay below nextId.
      const ids = [
        ...state.vehicles.map((v) => v.id),
        ...state.vehicles.flatMap((v) => v.units.map((u) => u.id)),
        ...state.routes.map((r) => r.id),
        ...state.routes.flatMap((r) => r.orders.map((o) => o.id)),
        ...state.groups.map((g) => g.id),
      ];
      expect(Math.max(...ids)).toBeLessThan(state.nextId);

      // A v7 save under the old key loads, migrates and is stored under the v11 key.
      storage.store.set('tycoon3d.save.v7', JSON.stringify(v7));
      expect(hasSave()).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (loaded.ok) {
        expect(loaded.state.version).toBe(15);
        expect(loaded.state).toEqual(state);
        expect(storage.store.has(CURRENT_KEY)).toBe(true);
      }
    } finally {
      storage.restore();
    }
  });

  test('v6 saves rebuild town buildings deterministically and migrate to v11', () => {
    const sim = buildPlayedGame(SEED);
    const v6 = toV6(sim.state);
    const state = validateGameState(v6);
    expect(state).not.toBeNull();
    if (!state) return;

    expect(state.version).toBe(15);
    expect(state.roads).toEqual(sim.state.roads);
    expect(state.industries).toEqual(sim.state.industries);
    expect(state.depots).toEqual(sim.state.depots);
    expect(state.stations).toEqual(sim.state.stations);
    expect(state.money).toBe(sim.state.money);
    expect('truck' in state).toBe(false);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0]!.transport).toBe('truck');
    expect(state.vehicles[0]!.typeId).toBe(sim.state.truck?.typeId ?? '');
    expect(state.vehicles[0]!.units[0]!.typeId).toBe(sim.state.truck?.typeId ?? '');
    expect(state.vehicles[0]!.units[0]!.cargo).toEqual(sim.state.truck?.cargo ?? null);
    expect(state.routes.length).toBe(1);
    expect(state.routes[0]!.orders.length).toBe(sim.state.truck?.orders.length ?? 0);
    expect(state.towns.length).toBe(sim.state.towns.length);
    expect(state.towns.map((t) => t.id)).toEqual(sim.state.towns.map((t) => t.id));
    expect(state.towns.map((t) => t.name)).toEqual(sim.state.towns.map((t) => t.name));

    const size = state.mapSize;
    const occupied = new Set<string>();
    for (const town of state.towns) {
      expect(town.buildings.length).toBeGreaterThan(0);
      expect(town.buildings.some((b) => b.tile.x === town.tile.x && b.tile.y === town.tile.y)).toBe(true);
      for (const b of town.buildings) {
        const idx = b.tile.y * size + b.tile.x;
        expect(state.heights[idx]).toBeGreaterThan(0);
        expect(state.roads[idx]).toBe(false);
        expect(b.variant).toBeGreaterThanOrEqual(0);
        expect(b.floors).toBeGreaterThanOrEqual(1);
        const key = `${b.tile.x},${b.tile.y}`;
        expect(occupied.has(key)).toBe(false);
        occupied.add(key);
      }
    }

    // Same v6 save always gives the same towns.
    const second = validateGameState(v6);
    expect(second).not.toBeNull();
    if (second) {
      expect((second.towns as TownState[])).toEqual(state.towns);
      expect(second.nextId).toBe(state.nextId);
    }
  });

  test('v5 saves gain seeded towns without losing the map, industries, truck or money', () => {
    const sim = buildPlayedGame(SEED);
    const v5 = toV5(sim.state);
    const state = validateGameState(v5);
    expect(state).not.toBeNull();
    if (!state) return;

    expect(state.version).toBe(15);
    expect(state.roads).toEqual(sim.state.roads);
    expect(state.industries).toEqual(sim.state.industries);
    expect(state.depots).toEqual(sim.state.depots);
    expect(state.stations).toEqual(sim.state.stations);
    expect(state.money).toBe(sim.state.money);
    expect('truck' in state).toBe(false);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0]!.transport).toBe('truck');
    expect(state.vehicles[0]!.typeId).toBe(sim.state.truck?.typeId ?? '');
    expect(state.vehicles[0]!.units[0]!.typeId).toBe(sim.state.truck?.typeId ?? '');
    expect(state.vehicles[0]!.units[0]!.cargo).toEqual(sim.state.truck?.cargo ?? null);
    expect(state.routes.length).toBe(1);
    expect(state.routes[0]!.orders.length).toBe(sim.state.truck?.orders.length ?? 0);
    expect(state.towns.length).toBeGreaterThanOrEqual(4);
    expect(new Set(state.towns.map((t) => t.name)).size).toBe(state.towns.length);
    const maxIndustryId = Math.max(...state.industries.map((i) => i.id));
    for (const town of state.towns) {
      expect(town.id).toBeGreaterThan(maxIndustryId);
      expect(town.id).toBeLessThan(state.nextId);
      expect(town.buildings.length).toBeGreaterThan(0);
    }

    // Deterministic: the same v5 save gives the same towns and nextId.
    const second = validateGameState(v5);
    expect(second).not.toBeNull();
    if (second) {
      expect(second.towns).toEqual(state.towns);
      expect(second.nextId).toBe(state.nextId);
    }
  });

  test('fresh v6 and v7 saves with no truck migrate to an empty fleet', () => {
    const fresh = Simulation.newGame(SEED);
    expect(fresh.state.truck).toBeNull();
    const fromV7 = validateGameState(toV7(fresh.state));
    expect(fromV7).not.toBeNull();
    if (fromV7) {
      expect(fromV7.vehicles).toEqual([]);
      expect(fromV7.routes).toEqual([]);
      expect(fromV7.groups).toEqual([]);
      expect(fromV7.company.cash).toBe(SETTINGS.startingMoney);
      expect(fromV7.ledger).toEqual([]);
      expect(fromV7.unlocks).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });
    }
    const fromV6 = validateGameState(toV6(fresh.state));
    expect(fromV6).not.toBeNull();
    if (fromV6) expect(fromV6.version).toBe(15);
    const fromV5 = validateGameState(toV5(fresh.state));
    expect(fromV5).not.toBeNull();
    if (fromV5) expect(fromV5.towns.length).toBeGreaterThanOrEqual(4);
  });

  test('invalid and unknown saves are rejected', () => {
    const sim = buildPlayedGame(SEED);
    const played = validateGameState(toV7(sim.state));
    expect(played).not.toBeNull();
    if (!played) return;

    expect(validateGameState(null)).toBeNull();
    expect(validateGameState('nope')).toBeNull();
    expect(validateGameState({})).toBeNull();
    expect(validateGameState([1, 2, 3])).toBeNull();
    expect(validateGameState({ ...cloneRaw(played), version: SAVE_VERSION + 1 })).toBeNull();
    expect(validateGameState({ ...cloneRaw(played), version: 4 })).toBeNull();
    expect(validateGameState({ ...cloneRaw(played), version: '8' })).toBeNull();

    // Corruption in a v7 save is caught after migration.
    const badV7 = toV7(sim.state);
    badV7.heights = [];
    expect(validateGameState(badV7)).toBeNull();
    const badV7Truck = toV7(sim.state);
    (badV7Truck.truck as Record<string, unknown>).typeId = 'no_such_truck';
    expect(validateGameState(badV7Truck)).toBeNull();
    const badV5 = toV5(sim.state);
    badV5.seed = 'seed';
    expect(validateGameState(badV5)).toBeNull();

    // Corruption in v8 fields.
    const badCompany = cloneRaw(played);
    (badCompany.company as Record<string, unknown>).cash = 'lots';
    expect(validateGameState(badCompany)).toBeNull();
    const badDebt = cloneRaw(played);
    (badDebt.company as Record<string, unknown>).debt = -1;
    expect(validateGameState(badDebt)).toBeNull();
    const missingCompany = cloneRaw(played);
    delete missingCompany.company;
    expect(validateGameState(missingCompany)).toBeNull();

    const badLedger = cloneRaw(played);
    (badLedger.ledger as Array<Record<string, unknown>>).push({
      id: played.industries[0].id,
      day: 0,
      category: 'delivery',
      amount: 10,
      refId: null,
      note: 'duplicate id',
    });
    expect(validateGameState(badLedger)).toBeNull();
    const badLedgerEntry = cloneRaw(played);
    (badLedgerEntry.ledger as Array<Record<string, unknown>>).push({
      id: played.nextId,
      day: 0,
      category: '',
      amount: 10,
      refId: null,
      note: '',
    });
    expect(validateGameState(badLedgerEntry)).toBeNull();

    const badVehicleRoute = cloneRaw(played);
    (badVehicleRoute.vehicles as Array<Record<string, unknown>>)[0].routeId = 999999;
    expect(validateGameState(badVehicleRoute)).toBeNull();
    const badVehicleId = cloneRaw(played);
    (badVehicleId.vehicles as Array<Record<string, unknown>>)[0].id = played.industries[0].id;
    expect(validateGameState(badVehicleId)).toBeNull();
    const badGroup = cloneRaw(played);
    (badGroup.groups as Array<Record<string, unknown>>)[0].routeIds = [999999];
    expect(validateGameState(badGroup)).toBeNull();
    const badUnlocks = cloneRaw(played);
    (badUnlocks.unlocks as Record<string, unknown>).milestones = { deliveries: -1 };
    expect(validateGameState(badUnlocks)).toBeNull();
    const badNextId = cloneRaw(played);
    badNextId.nextId = 1;
    expect(validateGameState(badNextId)).toBeNull();
  });
});
