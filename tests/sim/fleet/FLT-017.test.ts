import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../../src/data/industries';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../../src/data/vehicles/railRoster';
import { loadGame, saveGame, validateGameState } from '../../../src/save';
import {
  addVehicle,
  createFleetState,
  findTruckMirror,
  getFleetFromGameState,
  parseFleetState,
  serializeFleetState,
  syncFleetTruck,
  validateFleetState,
  type VehicleInput,
} from '../../../src/sim/fleet/state';
import { liveVehicleType } from '../../../src/sim/fleet/liveMovement';
import type { VehicleState } from '../../../src/sim/fleet/types';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../../src/sim/roads/maintenance';
import { SAVE_VERSION, Simulation } from '../../../src/sim/simulation';
import { createUnlockState } from '../../../src/sim/unlocks/registry';
import type { GameState, IndustryState, StationState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

function findFreeTileExcept(sim: Simulation, used: TileCoord[]): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (used.some((t) => t.x === x && t.y === y)) continue;
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

function findAdjacentFreeTiles(sim: Simulation): [TileCoord, TileCoord] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x + 1 < sim.size; x++) {
      if (isFreeLand(sim, x, y) && isFreeLand(sim, x + 1, y)) {
        return [
          { x, y },
          { x: x + 1, y },
        ];
      }
    }
  }
  throw new Error('No adjacent free tiles found');
}

interface StopSpot {
  stationTile: TileCoord;
  entryTile: TileCoord;
  industry: IndustryState;
}

function findStopSpot(sim: Simulation, wantProducer: boolean): StopSpot {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (wantProducer && type.kind !== 'producer') continue;
      return { stationTile: { x, y }, entryTile: { x, y: y - 1 }, industry };
    }
  }
  throw new Error('No stop spot found');
}

interface StopSetup extends StopSpot {
  station: StationState;
}

// Builds a north-facing stop next to an industry, a road on its entry tile and a truck on that road.
function setupStop(sim: Simulation, wantProducer: boolean): StopSetup {
  const spot = findStopSpot(sim, wantProducer);
  const built = sim.buildStation(spot.stationTile.x, spot.stationTile.y, 0);
  if (!built.ok) throw new Error(`buildStation failed: ${built.error}`);
  const road = sim.buildRoad(spot.entryTile.x, spot.entryTile.y);
  if (!road.ok) throw new Error(`buildRoad failed: ${road.error}`);
  const truck = sim.buyTruck(spot.entryTile.x, spot.entryTile.y);
  if (!truck.ok) throw new Error(`buyTruck failed: ${truck.error}`);
  const station = sim.stationAt(spot.stationTile.x, spot.stationTile.y);
  if (!station) throw new Error('Station missing after build');
  return { ...spot, station };
}

// A free land tile with water north of it and no adjacent industry: a stop there is not connected.
function findLonelyStopTile(sim: Simulation): TileCoord {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y)) continue;
      if (sim.adjacentIndustry(x, y)) continue;
      if (sim.isWater(x, y - 1)) return { x, y };
    }
  }
  throw new Error('No lonely stop tile found');
}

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

function addFleetVehicle(sim: Simulation, input: VehicleInput): VehicleState {
  return addVehicle(sim.fleet, input, () => sim.state.nextId++);
}

describe('FLT-017 fleet state in live Simulation', () => {
  test('newGame creates the FLT-001 fleet container on the v8 save shape', () => {
    const sim = Simulation.newGame(SEED);
    const s = sim.state;

    expect(s.version).toBe(SAVE_VERSION);
    expect(s.truck).toBeNull();
    expect(s.vehicles).toEqual([]);
    expect(s.routes).toEqual([]);
    expect(s.groups).toEqual([]);
    expect(s.unlocks).toEqual(createUnlockState());
    expect(s.unlocks).toEqual(createFleetState().unlocks);

    const fleet = sim.fleet;
    expect(fleet.vehicles).toBe(s.vehicles);
    expect(fleet.routes).toBe(s.routes);
    expect(fleet.groups).toBe(s.groups);
    expect(fleet.unlocks).toBe(s.unlocks);
    expect(fleet.stops).toEqual([]);
    expect(fleet.depots).toEqual([]);
    expect(fleet.cargoLots).toEqual([]);
    expect(validateFleetState(fleet, sim.size)).not.toBeNull();
    expect(validateGameState(s)).not.toBeNull();
  });

  test('buyTruck creates a fleet vehicle, route and group with IDs from state.nextId', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    const beforeNext = sim.state.nextId;
    const beforeMoney = sim.state.money;
    expect(sim.buyTruck(tile.x, tile.y).ok).toBe(true);

    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    expect(truck.id).toBe(1);
    expect(truck.name).toBe('Truck 1');
    const type = getTruckType(truck.typeId);
    expect(sim.state.money).toBe(beforeMoney - type.purchaseCost);

    expect(sim.state.vehicles.length).toBe(1);
    const vehicle = sim.state.vehicles[0];
    expect(vehicle.transport).toBe('truck');
    expect(vehicle.name).toBe('Truck 1');
    expect(vehicle.typeId).toBe(truck.typeId);
    expect(vehicle.tile).toEqual(tile);
    expect(vehicle.status).toBe('idle');
    expect(vehicle.currentOrder).toBe(-1);
    expect(vehicle.units.length).toBe(1);
    expect(vehicle.units[0].typeId).toBe(truck.typeId);
    expect(vehicle.units[0].cargo).toBeNull();
    expect(vehicle.id).toBeGreaterThanOrEqual(beforeNext);
    expect(vehicle.units[0].id).toBeGreaterThan(vehicle.id);

    expect(sim.state.routes.length).toBe(1);
    const route = sim.state.routes[0];
    expect(route.transport).toBe('truck');
    expect(route.orders).toEqual([]);
    expect(vehicle.routeId).toBe(route.id);

    expect(sim.state.groups.length).toBe(1);
    const group = sim.state.groups[0];
    expect(group.routeIds).toEqual([route.id]);
    expect(group.vehicleIds).toEqual([vehicle.id]);
    expect(vehicle.groupId).toBe(group.id);
    expect(route.groupId).toBe(group.id);
    expect(findTruckMirror(sim.state)).toBe(vehicle);

    const ids = [vehicle.id, vehicle.units[0].id, route.id, group.id];
    expect(new Set(ids).size).toBe(ids.length);
    expect(sim.state.nextId).toBeGreaterThan(Math.max(...ids));
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(sim.state)).not.toBeNull();

    // The legacy single-truck rule stays: a second buyTruck fails and the fleet does not change.
    const other = findFreeTile(sim);
    expect(sim.buildRoad(other.x, other.y).ok).toBe(true);
    const snapshot = JSON.parse(JSON.stringify(sim.state.vehicles));
    const second = sim.buyTruck(other.x, other.y);
    expect(second.ok).toBe(false);
    expect(second.error).toMatch(/already have a truck/i);
    expect(sim.state.vehicles).toEqual(snapshot);
    expect(sim.state.routes.length).toBe(1);
    expect(sim.state.groups.length).toBe(1);
  });

  test('order actions keep the fleet route, orders and vehicle in sync', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    const route = sim.state.routes[0];

    // First order at the producer stop.
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(route.orders.length).toBe(1);
    const firstTruckOrder = truck.orders[0];
    const firstRouteOrder = route.orders[0];
    expect(firstRouteOrder.stopId).toBe(firstTruckOrder.stopId);
    expect(firstRouteOrder.tile).toEqual(firstTruckOrder.tile);
    expect(firstRouteOrder.load).toBe('load');
    expect(firstRouteOrder.status).toBe('active');
    expect(firstRouteOrder.ghostTicks).toBe(0);
    expect(firstRouteOrder.waitTicks).toBe(0);
    expect(firstRouteOrder.cargoId).toBeNull();
    expect(firstRouteOrder.id).not.toBe(firstTruckOrder.id);
    expect(firstRouteOrder.id).toBeGreaterThan(firstTruckOrder.id);
    expect(vehicle.currentOrder).toBe(truck.currentOrder);
    expect(vehicle.status).toBe(truck.status);
    expect(vehicle.tile).toEqual(truck.tile);
    expect(vehicle.path).toEqual(truck.path);
    expect(vehicle.progress).toBe(truck.progress);
    expect(validateGameState(sim.state)).not.toBeNull();

    // A second order at a lonely stop on another tile.
    const lonelyTile = findLonelyStopTile(sim);
    expect(sim.buildStation(lonelyTile.x, lonelyTile.y, 0).ok).toBe(true);
    expect(sim.addOrderAt(lonelyTile.x, lonelyTile.y).ok).toBe(true);
    expect(truck.orders.length).toBe(2);
    expect(route.orders.length).toBe(2);
    const secondRouteOrder = route.orders[1];
    expect(secondRouteOrder.tile).toEqual(lonelyTile);
    expect(secondRouteOrder.id).toBeGreaterThan(firstRouteOrder.id);

    // Load rules update the route order in place, keeping its ID.
    expect(sim.toggleOrderLoad(0).ok).toBe(true);
    expect(truck.orders[0].load).toBe('full');
    expect(route.orders[0].load).toBe('full');
    expect(route.orders[0].id).toBe(firstRouteOrder.id);
    expect(sim.setOrderLoad(1, 'full').ok).toBe(true);
    expect(route.orders[1].load).toBe('full');
    expect(route.orders[1].id).toBe(secondRouteOrder.id);

    // Moving orders reorders the route plan and keeps each order's ID with its stop tile.
    expect(sim.moveOrder(0, 1).ok).toBe(true);
    expect(truck.orders.map((o) => o.tile)).toEqual([lonelyTile, setup.stationTile]);
    expect(route.orders.map((o) => o.tile)).toEqual([lonelyTile, setup.stationTile]);
    expect(route.orders.map((o) => o.id)).toEqual([secondRouteOrder.id, firstRouteOrder.id]);
    expect(vehicle.currentOrder).toBe(truck.currentOrder);
    expect(validateGameState(sim.state)).not.toBeNull();

    // Removing the lonely order leaves the producer order and its route order.
    expect(sim.removeOrder(0).ok).toBe(true);
    expect(truck.orders.length).toBe(1);
    expect(route.orders.length).toBe(1);
    expect(route.orders[0].id).toBe(firstRouteOrder.id);
    expect(route.orders[0].tile).toEqual(setup.stationTile);
    expect(vehicle.currentOrder).toBe(truck.currentOrder);
    expect(validateGameState(sim.state)).not.toBeNull();

    // Ticks mirror cargo, counters and status to the fleet vehicle and unit.
    for (let k = 0; k < 3; k++) sim.tick();
    expect(truck.cargo).not.toBeNull();
    expect(vehicle.ticksActive).toBe(truck.ticksActive);
    expect(vehicle.trips).toBe(truck.trips);
    expect(vehicle.incomeTotal).toBe(truck.incomeTotal);
    expect(vehicle.runningCostTotal).toBe(truck.runningCostTotal);
    expect(vehicle.units[0].ageTicks).toBe(truck.ticksActive);
    expect(vehicle.units[0].cargo).toEqual(truck.cargo);
    expect(vehicle.status).toBe(truck.status);
    expect(vehicle.tile).toEqual(truck.tile);
    expect(vehicle.path).toEqual(truck.path);
    expect(vehicle.progress).toBe(truck.progress);
    expect(route.orders[0].ghostTicks).toBe(truck.orders[0].ghostTicks);
    expect(route.orders[0].status).toBe(truck.orders[0].status);
    expect(validateGameState(sim.state)).not.toBeNull();

    // Bulldozing the stop turns the order into a ghost in both places; rebuilding restores it.
    expect(sim.bulldoze(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(truck.orders[0].status).toBe('ghost');
    expect(route.orders[0].status).toBe('ghost');
    expect(route.orders[0].ghostTicks).toBe(SETTINGS.ghostGraceTicks);
    expect(route.orders[0].id).toBe(firstRouteOrder.id);
    expect(validateGameState(sim.state)).not.toBeNull();
    expect(sim.buildStation(setup.stationTile.x, setup.stationTile.y, 0).ok).toBe(true);
    const rebuilt = sim.stationAt(setup.stationTile.x, setup.stationTile.y);
    expect(rebuilt).not.toBeNull();
    if (!rebuilt) return;
    expect(truck.orders[0].status).toBe('active');
    expect(route.orders[0].status).toBe('active');
    expect(route.orders[0].stopId).toBe(rebuilt.id);
    expect(route.orders[0].id).toBe(firstRouteOrder.id);
    expect(validateGameState(sim.state)).not.toBeNull();

    // Clearing orders empties the route plan and stops the truck.
    sim.clearOrders();
    expect(truck.orders).toEqual([]);
    expect(route.orders).toEqual([]);
    expect(vehicle.currentOrder).toBe(-1);
    expect(vehicle.status).toBe('idle');
    expect(validateGameState(sim.state)).not.toBeNull();

    // Two orders at the same stop keep distinct route order IDs through move and remove.
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    expect(route.orders.length).toBe(2);
    const sameStopA = route.orders[0].id;
    const sameStopB = route.orders[1].id;
    expect(sameStopB).toBeGreaterThan(sameStopA);
    expect(sim.moveOrder(0, 1).ok).toBe(true);
    expect(route.orders.map((o) => o.id)).toEqual([sameStopB, sameStopA]);
    expect(sim.removeOrder(0).ok).toBe(true);
    expect(route.orders.length).toBe(1);
    expect(route.orders[0].id).toBe(sameStopA);
    expect(truck.orders.length).toBe(1);
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('multi-vehicle tick advances every fleet vehicle and charges running costs', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    expect(sim.buyTruck(tile.x, tile.y).ok).toBe(true);
    const truck = sim.state.truck;
    expect(truck).not.toBeNull();
    if (!truck) return;
    const mirror = findTruckMirror(sim.state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;

    // A second truck driving along a two-tile path.
    const [a, b] = findAdjacentFreeTiles(sim);
    const second = addFleetVehicle(sim, {
      name: 'Truck 2',
      transport: 'truck',
      typeId: 'small_truck',
      tile: a,
      lastDir: { dx: 1, dy: 0 },
      status: 'driving',
      path: [a, b],
      pathIndex: 0,
      progress: 0,
    });
    expect(second.id).toBeGreaterThan(mirror.id);
    expect(second.units[0].id).toBeGreaterThan(second.id);

    // A train with a locomotive and one wagon.
    const trainTile = findFreeTileExcept(sim, [tile, a, b]);
    const train = addFleetVehicle(sim, {
      name: 'Yard Shunter 1',
      transport: 'train',
      typeId: 'yard_shunter',
      tile: trainTile,
      units: [
        { typeId: 'yard_shunter' },
        { typeId: 'open_wagon', cargo: { typeId: 'grain', amount: 5 } },
      ],
    });
    expect(train.units.length).toBe(2);
    expect(sim.state.vehicles.length).toBe(3);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(sim.state)).not.toBeNull();

    const moneyBefore = sim.state.money;
    const truckCost = getTruckType(truck.typeId).runningCostPerDay;
    const secondCost = getTruckType('small_truck').runningCostPerDay;
    const loco = RAIL_LOCO_TYPES.find((t) => t.id === 'yard_shunter');
    const wagon = RAIL_WAGON_TYPES.find((t) => t.id === 'open_wagon');
    expect(loco).toBeDefined();
    expect(wagon).toBeDefined();
    if (!loco || !wagon) return;
    const trainCost = loco.runningCostPerDay + wagon.runningCostPerDay;

    // Five ticks move the second truck one tile to b and finish its path.
    for (let k = 0; k < 5; k++) sim.tick();
    expect(second.status).toBe('idle');
    expect(second.tile).toEqual(b);
    expect(second.path).toEqual([]);
    expect(second.pathIndex).toBe(0);
    expect(second.progress).toBe(0);
    expect(second.units[0].mileage).toBe(1);
    expect(second.ticksActive).toBe(5);
    expect(train.ticksActive).toBe(5);
    expect(mirror.ticksActive).toBe(5);
    expect(truck.ticksActive).toBe(5);
    expect(validateGameState(sim.state)).not.toBeNull();

    // Finish the day: every vehicle pays its daily running cost once and the one dirt road
    // tile pays its daily upkeep (ECO-025).
    for (let k = 5; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(sim.state.day).toBe(1);
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBe(0.05);
    expect(sim.state.money).toBeCloseTo(moneyBefore - truckCost - secondCost - trainCost - upkeep, 6);
    const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(1);
    expect(upkeepLines[0]).toMatchObject({ day: 1, category: 'maintenance', amount: -upkeep, refId: null });
    expect(truck.runningCostTotal).toBe(truckCost);
    expect(mirror.runningCostTotal).toBe(truckCost);
    expect(second.runningCostTotal).toBe(secondCost);
    expect(train.runningCostTotal).toBe(trainCost);
    expect(second.ticksActive).toBe(SETTINGS.ticksPerDay);
    expect(train.ticksActive).toBe(SETTINGS.ticksPerDay);
    expect(train.units.every((u) => u.ageTicks === SETTINGS.ticksPerDay)).toBe(true);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('fleet vehicles tick even when there is no legacy truck', () => {
    const sim = Simulation.newGame(SEED);
    const tile = findFreeTile(sim);
    const vehicle = addFleetVehicle(sim, {
      name: 'Fleet Truck 1',
      transport: 'truck',
      typeId: 'small_truck',
      tile,
    });
    const cost = getTruckType('small_truck').runningCostPerDay;
    const moneyBefore = sim.state.money;
    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(sim.state.day).toBe(1);
    expect(vehicle.ticksActive).toBe(SETTINGS.ticksPerDay);
    expect(vehicle.units[0].ageTicks).toBe(SETTINGS.ticksPerDay);
    expect(vehicle.runningCostTotal).toBe(cost);
    expect(sim.state.money).toBe(moneyBefore - cost);
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('plane and boat fleet vehicles tick counters and pay their daily running cost', () => {
    const sim = Simulation.newGame(SEED);
    const [planeTile, boatTile] = findAdjacentFreeTiles(sim);
    const plane = addFleetVehicle(sim, {
      name: 'Sky Hopper 1',
      transport: 'plane',
      typeId: 'sky_hopper',
      tile: planeTile,
    });
    const boat = addFleetVehicle(sim, {
      name: 'River Barge 1',
      transport: 'boat',
      typeId: 'river_barge',
      tile: boatTile,
    });
    const planeCost = liveVehicleType('sky_hopper')?.runningCostPerDay ?? 0;
    const boatCost = liveVehicleType('river_barge')?.runningCostPerDay ?? 0;
    expect(planeCost).toBeGreaterThan(0);
    expect(boatCost).toBeGreaterThan(0);
    const moneyBefore = sim.state.money;
    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(plane.ticksActive).toBe(SETTINGS.ticksPerDay);
    expect(plane.units[0].ageTicks).toBe(SETTINGS.ticksPerDay);
    expect(boat.ticksActive).toBe(SETTINGS.ticksPerDay);
    expect(boat.units[0].ageTicks).toBe(SETTINGS.ticksPerDay);
    // Plane and boat rosters (VEH-017, VEH-018) are live: both pay their daily running cost.
    expect(plane.runningCostTotal).toBe(planeCost);
    expect(boat.runningCostTotal).toBe(boatCost);
    expect(sim.state.money).toBe(moneyBefore - planeCost - boatCost);
    expect(validateGameState(sim.state)).not.toBeNull();
  });

  test('loading a truck-only v8 save repairs the fleet mirror at once', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, false);
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    const truckOnly = JSON.parse(JSON.stringify(sim.state)) as GameState;
    truckOnly.vehicles = [];
    truckOnly.routes = [];
    truckOnly.groups = [];
    truckOnly.unlocks = createUnlockState();
    expect(validateGameState(truckOnly)).not.toBeNull();
    const beforeNext = truckOnly.nextId;

    const restored = Simulation.newGame(SEED);
    restored.loadState(truckOnly);
    expect(restored.state.truck).not.toBeNull();
    expect(restored.state.vehicles.length).toBe(1);
    expect(restored.state.routes.length).toBe(1);
    expect(restored.state.groups.length).toBe(1);
    const mirror = findTruckMirror(restored.state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;
    expect(mirror.id).toBeGreaterThanOrEqual(beforeNext);
    expect(restored.state.nextId).toBeGreaterThan(mirror.units[0].id);
    expect(restored.state.routes[0].orders.length).toBe(1);
    expect(restored.fleet.vehicles.length).toBe(1);
    expect(validateFleetState(restored.fleet, restored.size)).not.toBeNull();
    expect(validateGameState(restored.state)).not.toBeNull();
    restored.tick();
    expect(validateGameState(restored.state)).not.toBeNull();
  });

  test('save and load round-trips 2+ vehicles, orders, cargo and IDs', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(SEED);
      const setup = setupStop(sim, true);
      expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
      // Let the truck load cargo at the producer stop.
      for (let k = 0; k < 3; k++) sim.tick();
      const truck = sim.state.truck;
      expect(truck).not.toBeNull();
      if (!truck) return;
      expect(truck.cargo).not.toBeNull();
      const mirror = findTruckMirror(sim.state);
      expect(mirror).not.toBeNull();
      if (!mirror) return;
      expect(mirror.units[0].cargo).toEqual(truck.cargo);

      // Second truck on the same route.
      const secondTile = findFreeTileExcept(sim, [truck.tile, setup.stationTile]);
      const second = addFleetVehicle(sim, {
        name: 'Truck 2',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: mirror.routeId,
        tile: secondTile,
        status: 'idle',
      });
      expect(second.routeId).toBe(mirror.routeId);
      expect(second.currentOrder).toBe(0);

      // A train with a consist and cargo.
      const trainTile = findFreeTileExcept(sim, [truck.tile, setup.stationTile, secondTile]);
      const train = addFleetVehicle(sim, {
        name: 'Yard Shunter 1',
        transport: 'train',
        typeId: 'yard_shunter',
        tile: trainTile,
        units: [
          { typeId: 'yard_shunter' },
          { typeId: 'open_wagon', cargo: { typeId: 'grain', amount: 12 } },
        ],
      });
      expect(sim.state.vehicles.length).toBe(3);
      expect(validateGameState(sim.state)).not.toBeNull();

      const original = JSON.parse(JSON.stringify(sim.state)) as GameState;
      expect(saveGame(sim.state).ok).toBe(true);
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      expect(loaded.state.version).toBe(SAVE_VERSION);
      expect(loaded.state).toEqual(original);
      expect(loaded.state.vehicles.length).toBe(3);
      expect(loaded.state.vehicles.map((v) => v.id)).toEqual(original.vehicles.map((v) => v.id));
      expect(loaded.state.routes).toEqual(original.routes);
      expect(loaded.state.groups).toEqual(original.groups);
      expect(loaded.state.unlocks).toEqual(original.unlocks);
      expect(loaded.state.routes[0].orders.length).toBe(1);
      expect(loaded.state.routes[0].orders[0].id).toBe(original.routes[0].orders[0].id);
      expect(loaded.state.routes[0].orders[0].stopId).toBe(setup.station.id);
      const loadedTrain = loaded.state.vehicles.find((v) => v.id === train.id);
      expect(loadedTrain).toBeDefined();
      if (!loadedTrain) return;
      expect(loadedTrain.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon']);
      expect(loadedTrain.units[1].cargo).toEqual({ typeId: 'grain', amount: 12 });
      const loadedSecond = loaded.state.vehicles.find((v) => v.id === second.id);
      expect(loadedSecond).toBeDefined();
      if (!loadedSecond) return;
      expect(loadedSecond.routeId).toBe(mirror.routeId);
      expect(loadedSecond.currentOrder).toBe(0);

      // The fleet container round-trips on its own too.
      const fleetCopy = parseFleetState(serializeFleetState(sim.fleet), sim.size);
      expect(fleetCopy).not.toBeNull();
      expect(fleetCopy).toEqual(sim.fleet);

      // A restored simulation ticks in step with the original.
      const restored = Simulation.newGame(SEED);
      restored.loadState(loaded.state);
      expect(validateFleetState(restored.fleet, restored.size)).not.toBeNull();
      for (let k = 0; k < 25; k++) {
        sim.tick();
        restored.tick();
      }
      expect(restored.state).toEqual(sim.state);
      expect(validateGameState(restored.state)).not.toBeNull();
    } finally {
      storage.restore();
    }
  });

  test('fleet view shares game arrays and sync is idempotent', () => {
    const sim = Simulation.newGame(SEED);
    const setup = setupStop(sim, false);
    expect(sim.addOrderAt(setup.stationTile.x, setup.stationTile.y).ok).toBe(true);
    const fleet = getFleetFromGameState(sim.state);
    expect(fleet.vehicles).toBe(sim.state.vehicles);
    expect(fleet.routes).toBe(sim.state.routes);
    expect(fleet.groups).toBe(sim.state.groups);
    expect(fleet.unlocks).toBe(sim.state.unlocks);
    expect(fleet.stops.length).toBe(1);
    expect(fleet.stops[0].id).toBe(setup.station.id);
    expect(fleet.stops[0].kind).toBe('truck_stop');

    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    const route = sim.state.routes[0];
    const group = sim.state.groups[0];
    const orderId = route.orders[0].id;
    const nextId = sim.state.nextId;
    const snapshot = JSON.parse(JSON.stringify(sim.state.vehicles));

    expect(syncFleetTruck(sim.state)).toBe(vehicle);
    expect(syncFleetTruck(sim.state)).toBe(vehicle);
    expect(sim.state.nextId).toBe(nextId);
    expect(sim.state.vehicles).toEqual(snapshot);
    expect(sim.state.vehicles.length).toBe(1);
    expect(sim.state.routes.length).toBe(1);
    expect(sim.state.groups.length).toBe(1);
    expect(route.id).toBe(sim.state.routes[0].id);
    expect(group.id).toBe(sim.state.groups[0].id);
    expect(route.orders[0].id).toBe(orderId);

    // addVehicle on the fleet view adds to the live game state with IDs from nextId.
    const tile = findFreeTileExcept(sim, [vehicle.tile, setup.stationTile]);
    const added = addVehicle(
      fleet,
      { name: 'Truck 2', transport: 'truck', typeId: 'small_truck', tile },
      () => sim.state.nextId++,
    );
    expect(sim.state.vehicles).toContain(added);
    expect(sim.state.vehicles.length).toBe(2);
    expect(added.id).toBeGreaterThanOrEqual(nextId);
    expect(sim.state.nextId).toBeGreaterThan(added.units[0].id);
    expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
    expect(validateGameState(sim.state)).not.toBeNull();
  });
});
