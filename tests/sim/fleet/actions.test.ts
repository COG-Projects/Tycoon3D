import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { RAIL_VEHICLE_TYPES } from '../../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import type {
  BoatVehicleType,
  PlaneVehicleType,
  VehicleType,
} from '../../../src/data/vehicles/types';
import { validateGameState } from '../../../src/save';
import {
  FLEET_VEHICLE_REGISTRY,
  buyVehicle,
  checkBuyVehicle,
  checkCloneVehicle,
  checkSellVehicle,
  cloneVehicle,
  getDefaultVehicleResaleValue,
  getVehicleResaleValue,
  nextVehicleName,
  sellVehicle,
  type BuyVehicleRequest,
  type CloneVehicleRequest,
  type SellVehicleRequest,
  type VehicleActionOptions,
} from '../../../src/sim/fleet/actions';
import { findTruckMirror, syncFleetTruck, validateFleetState } from '../../../src/sim/fleet/state';
import type { Depot, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import type { Route, RouteGroup } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import { createVehicleRegistry, type VehicleRegistry } from '../../../src/sim/unlocks/registry';
import type { GameState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;

const STARTER_UNLOCK = { starter: true, year: null, milestones: [], contract: null } as const;

const SKY_HOPPER: PlaneVehicleType = {
  id: 'sky_hopper',
  name: 'Sky Hopper',
  description: 'Test feeder plane.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 8_000,
  runningCostPerDay: 4,
  reliability: 0.88,
  unlock: { ...STARTER_UNLOCK },
  capacity: 12,
  speedTilesPerSec: 4,
  range: 24,
  minAirport: 'airstrip',
  cargoClasses: ['general', 'mail'],
  primaryColor: 0x2f9e8f,
  secondaryColor: 0xf3f0e4,
};

const RIVER_BARGE: BoatVehicleType = {
  id: 'river_barge',
  name: 'River Barge',
  description: 'Test river barge.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 7_000,
  runningCostPerDay: 3.5,
  reliability: 0.86,
  unlock: { ...STARTER_UNLOCK },
  capacity: 40,
  speedTilesPerSec: 1.8,
  draft: 1,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x6a4c93,
  secondaryColor: 0xf0e6d2,
};

const TEST_REGISTRY: VehicleRegistry = createVehicleRegistry([
  ...STAGE1_VEHICLE_TYPES,
  ...RAIL_VEHICLE_TYPES,
  SKY_HOPPER,
  RIVER_BARGE,
]);

// Fleet depots for rail, boats and planes. They are not in the v8 save yet, so tests pass
// them through VehicleActionOptions.fleetDepots. Entry tiles: rail east, boat south, plane west.
function makeFleetDepots(): { rail: Depot; boat: Depot; plane: Depot; road: Depot } {
  return {
    rail: {
      id: 9001,
      kind: 'rail_depot',
      tile: { x: 10, y: 10 },
      orientation: 1,
      tiles: [{ x: 10, y: 10 }],
    },
    boat: {
      id: 9002,
      kind: 'boatyard',
      tile: { x: 12, y: 10 },
      orientation: 2,
      tiles: [{ x: 12, y: 10 }],
    },
    plane: {
      id: 9003,
      kind: 'hangar',
      tile: { x: 14, y: 10 },
      orientation: 3,
      tiles: [{ x: 14, y: 10 }],
    },
    road: {
      id: 9004,
      kind: 'road_depot',
      tile: { x: 16, y: 10 },
      orientation: 0,
      tiles: [{ x: 16, y: 10 }],
    },
  };
}

function makeOptions(fleetDepots = makeFleetDepots()): VehicleActionOptions {
  return {
    registry: TEST_REGISTRY,
    fleetDepots: [fleetDepots.rail, fleetDepots.boat, fleetDepots.plane, fleetDepots.road],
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

function findFreeTile(sim: Simulation): TileCoord {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

interface RoadDepotSetup {
  depotId: number;
  depotTile: TileCoord;
  entryTile: TileCoord;
}

// Builds a north-facing road depot on a free tile with a road on its entry tile.
function buildRoadDepot(sim: Simulation): RoadDepotSetup {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      expect(sim.buildRoad(x, y - 1).ok).toBe(true);
      expect(sim.buildDepot(x, y, 0).ok).toBe(true);
      const depot = sim.depotAt(x, y);
      if (!depot) throw new Error('Depot missing after build');
      return { depotId: depot.id, depotTile: { x, y }, entryTile: { x, y: y - 1 } };
    }
  }
  throw new Error('No road depot spot found');
}

// Builds a north-facing road depot on a free tile with no road on its entry tile.
function buildDisconnectedDepot(sim: Simulation): number {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y)) continue;
      if (sim.hasRoad(x, y - 1)) continue;
      expect(sim.buildDepot(x, y, 0).ok).toBe(true);
      const depot = sim.depotAt(x, y);
      if (!depot) throw new Error('Depot missing after build');
      return depot.id;
    }
  }
  throw new Error('No disconnected depot spot found');
}

function addRoute(
  state: GameState,
  transport: TransportKind,
  orderStop?: { id: number; tile: TileCoord },
): Route {
  const route: Route = {
    id: state.nextId++,
    name: `${transport} route`,
    transport,
    orders: orderStop
      ? [
          {
            id: state.nextId++,
            stopId: orderStop.id,
            tile: { x: orderStop.tile.x, y: orderStop.tile.y },
            load: 'load',
            status: 'active',
            ghostTicks: 0,
            waitTicks: 0,
            cargoId: null,
          },
        ]
      : [],
    groupId: null,
  };
  state.routes.push(route);
  return route;
}

function addGroup(state: GameState, name = 'Test group'): RouteGroup {
  const group: RouteGroup = {
    id: state.nextId++,
    name,
    routeIds: [],
    vehicleIds: [],
    sharedOrders: null,
    color: null,
  };
  state.groups.push(group);
  return group;
}

function linkRouteToGroup(route: Route, group: RouteGroup): void {
  route.groupId = group.id;
  if (!group.routeIds.includes(route.id)) group.routeIds.push(route.id);
}

function addStation(sim: Simulation): { id: number; tile: TileCoord } {
  const tile = findFreeTile(sim);
  expect(sim.buildStation(tile.x, tile.y, 0).ok).toBe(true);
  const station = sim.state.stations[sim.state.stations.length - 1];
  return { id: station.id, tile: { x: station.tile.x, y: station.tile.y } };
}

function expectValid(sim: Simulation): void {
  expect(validateFleetState(sim.fleet, sim.size)).not.toBeNull();
  expect(validateGameState(sim.state)).not.toBeNull();
}

function expectFreshUnit(unit: VehicleState['units'][number], typeId: string): void {
  expect(unit.typeId).toBe(typeId);
  expect(unit.condition).toBe(1);
  expect(unit.mileage).toBe(0);
  expect(unit.ageTicks).toBe(0);
  expect(unit.cargo).toBeNull();
}

describe('FLT-002 fleet buy, sell and clone actions', () => {
  test('default registry covers Stage 1 trucks and the rail roster', () => {
    expect(FLEET_VEHICLE_REGISTRY.byId.get('small_truck')).toBeDefined();
    expect(FLEET_VEHICLE_REGISTRY.byId.get('city_van')).toBeDefined();
    expect(FLEET_VEHICLE_REGISTRY.byId.get('yard_shunter')).toBeDefined();
    expect(FLEET_VEHICLE_REGISTRY.byId.get('open_wagon')).toBeDefined();
    expect(FLEET_VEHICLE_REGISTRY.types.length).toBeGreaterThanOrEqual(34);
    expect(FLEET_VEHICLE_REGISTRY.byId.get('small_truck')?.purchaseCost).toBe(3_000);
  });

  test('buys a truck at a connected road depot with fresh state and stable IDs', () => {
    const sim = Simulation.newGame(SEED);
    const depot = buildRoadDepot(sim);
    const state = sim.state;
    const beforeMoney = state.money;
    const beforeNext = state.nextId;
    const request: BuyVehicleRequest = {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    };

    // Check is pure and reports the price.
    const check = checkBuyVehicle(state, request);
    expect(check).toEqual({ ok: true, cost: 3_000 });
    expect(state.money).toBe(beforeMoney);
    expect(state.nextId).toBe(beforeNext);
    expect(state.vehicles).toEqual([]);

    const result = buyVehicle(state, request);
    expect(result.ok).toBe(true);
    expect(result.cost).toBe(3_000);
    const vehicle = result.vehicle;
    expect(vehicle).toBeDefined();
    if (!vehicle) return;

    expect(vehicle.id).toBeGreaterThanOrEqual(beforeNext);
    expect(vehicle.units.length).toBe(1);
    expect(vehicle.units[0].id).toBeGreaterThan(vehicle.id);
    expect(state.nextId).toBeGreaterThan(vehicle.units[0].id);
    expect(state.money).toBe(beforeMoney - 3_000);
    expect(state.vehicles.length).toBe(1);
    expect(state.vehicles[0]).toBe(vehicle);

    expect(vehicle.name).toBe('Small Truck 1');
    expect(vehicle.transport).toBe('truck');
    expect(vehicle.typeId).toBe('small_truck');
    expect(vehicle.routeId).toBeNull();
    expect(vehicle.groupId).toBeNull();
    expect(vehicle.tile).toEqual(depot.entryTile);
    expect(vehicle.lastDir).toEqual({ dx: 0, dy: 0 });
    expect(vehicle.currentOrder).toBe(-1);
    expect(vehicle.path).toEqual([]);
    expect(vehicle.pathIndex).toBe(0);
    expect(vehicle.progress).toBe(0);
    expect(vehicle.status).toBe('idle');
    expect(vehicle.dwellTicks).toBe(0);
    expect(vehicle.dwellReason).toBeNull();
    expect(vehicle.alert).toBeNull();
    expect(vehicle.tripDistance).toBe(0);
    expect(vehicle.tripTicks).toBe(0);
    expect(vehicle.ticksActive).toBe(0);
    expect(vehicle.trips).toBe(0);
    expect(vehicle.incomeTotal).toBe(0);
    expect(vehicle.runningCostTotal).toBe(0);
    expectFreshUnit(vehicle.units[0], 'small_truck');
    expectValid(sim);

    // The next truck of the same type takes the next number and fresh IDs.
    const second = buyVehicle(state, request);
    expect(second.ok).toBe(true);
    expect(second.cost).toBe(3_000);
    expect(second.vehicle?.name).toBe('Small Truck 2');
    expect(second.vehicle?.id).not.toBe(vehicle.id);
    expect(second.vehicle?.units[0].id).not.toBe(vehicle.units[0].id);
    expect(state.money).toBe(beforeMoney - 6_000);

    // A custom name is kept; a blank name picks the next automatic name.
    const named = buyVehicle(state, { ...request, name: 'Express Hauler' });
    expect(named.ok).toBe(true);
    expect(named.vehicle?.name).toBe('Express Hauler');
    const blank = buyVehicle(state, { ...request, name: '   ' });
    expect(blank.ok).toBe(true);
    expect(blank.vehicle?.name).toBe('Small Truck 3');
    expect(state.vehicles.map((v) => v.name)).toEqual([
      'Small Truck 1',
      'Small Truck 2',
      'Express Hauler',
      'Small Truck 3',
    ]);
    expectValid(sim);

    // A route and group can be assigned on buy; the vehicle joins the group list.
    const route = addRoute(state, 'truck');
    const group = addGroup(state);
    linkRouteToGroup(route, group);
    const assigned = buyVehicle(state, {
      ...request,
      typeId: 'city_van',
      routeId: route.id,
      groupId: group.id,
    });
    expect(assigned.ok).toBe(true);
    expect(assigned.cost).toBe(2_600);
    expect(assigned.vehicle?.name).toBe('City Van 1');
    expect(assigned.vehicle?.routeId).toBe(route.id);
    expect(assigned.vehicle?.groupId).toBe(group.id);
    expect(assigned.vehicle?.currentOrder).toBe(-1);
    expect(group.vehicleIds).toEqual([assigned.vehicle!.id]);
    expectValid(sim);

    // Missing groupId joins the route group; a route with orders starts at order 0.
    const station = addStation(sim);
    const orderedRoute = addRoute(state, 'truck', station);
    const orderedGroup = addGroup(state);
    linkRouteToGroup(orderedRoute, orderedGroup);
    const onRoute = buyVehicle(state, {
      ...request,
      routeId: orderedRoute.id,
    });
    expect(onRoute.ok).toBe(true);
    expect(onRoute.vehicle?.groupId).toBe(orderedGroup.id);
    expect(onRoute.vehicle?.currentOrder).toBe(0);
    expect(orderedGroup.vehicleIds).toEqual([onRoute.vehicle!.id]);
    expectValid(sim);
  });

  test('buys trucks, trains, planes and boats at depots of the matching kind', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const depot = buildRoadDepot(sim);
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);

    // The default registry already knows the rail roster: no custom registry needed.
    const defaultTrainCheck = checkBuyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon'],
        depotId: fleet.rail.id,
      },
      { fleetDepots: options.fleetDepots },
    );
    expect(defaultTrainCheck).toEqual({ ok: true, cost: 10_200 });

    const cases: Array<{
      transport: TransportKind;
      typeId: string;
      wagonTypeIds?: string[];
      depot: Depot;
      cost: number;
      entry: TileCoord;
      unitTypes: string[];
    }> = [
      {
        transport: 'truck',
        typeId: 'city_van',
        depot: fleet.road,
        cost: 2_600,
        entry: { x: 16, y: 9 },
        unitTypes: ['city_van'],
      },
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depot: fleet.rail,
        cost: 12_600,
        entry: { x: 11, y: 10 },
        unitTypes: ['yard_shunter', 'open_wagon', 'van_wagon'],
      },
      {
        transport: 'plane',
        typeId: 'sky_hopper',
        depot: fleet.plane,
        cost: 8_000,
        entry: { x: 13, y: 10 },
        unitTypes: ['sky_hopper'],
      },
      {
        transport: 'boat',
        typeId: 'river_barge',
        depot: fleet.boat,
        cost: 7_000,
        entry: { x: 12, y: 11 },
        unitTypes: ['river_barge'],
      },
    ];

    const ids = new Set<number>();
    for (const entry of cases) {
      const beforeMoney = state.money;
      const beforeNext = state.nextId;
      const request: BuyVehicleRequest = {
        transport: entry.transport,
        typeId: entry.typeId,
        depotId: entry.depot.id,
        ...(entry.wagonTypeIds ? { wagonTypeIds: entry.wagonTypeIds } : {}),
      };
      expect(checkBuyVehicle(state, request, options)).toEqual({ ok: true, cost: entry.cost });
      const result = buyVehicle(state, request, options);
      expect(result.ok).toBe(true);
      expect(result.cost).toBe(entry.cost);
      const vehicle = result.vehicle;
      expect(vehicle).toBeDefined();
      if (!vehicle) return;

      expect(vehicle.transport).toBe(entry.transport);
      expect(vehicle.typeId).toBe(entry.typeId);
      expect(vehicle.units.map((u) => u.typeId)).toEqual(entry.unitTypes);
      expect(vehicle.tile).toEqual(entry.entry);
      expect(vehicle.status).toBe('idle');
      expect(vehicle.routeId).toBeNull();
      expect(vehicle.groupId).toBeNull();
      expect(vehicle.currentOrder).toBe(-1);
      expect(vehicle.path).toEqual([]);
      expect(vehicle.id).toBeGreaterThanOrEqual(beforeNext);
      expect(state.money).toBe(beforeMoney - entry.cost);
      expect(state.nextId).toBeGreaterThan(vehicle.units[vehicle.units.length - 1].id);
      for (const unit of vehicle.units) {
        expectFreshUnit(unit, unit.typeId);
        expect(ids.has(unit.id)).toBe(false);
        ids.add(unit.id);
      }
      expect(ids.has(vehicle.id)).toBe(false);
      ids.add(vehicle.id);
      expectValid(sim);
    }

    // A lone locomotive is a valid train: no wagons needed.
    const lone = buyVehicle(
      state,
      { transport: 'train', typeId: 'yard_shunter', depotId: fleet.rail.id },
      options,
    );
    expect(lone.ok).toBe(true);
    expect(lone.cost).toBe(8_000);
    expect(lone.vehicle?.units.map((u) => u.typeId)).toEqual(['yard_shunter']);
    expect(lone.vehicle?.name).toBe('Yard Shunter 2');
    expectValid(sim);

    // Wrong depot kinds fail for every transport and name the needed depot kind.
    for (const entry of cases) {
      const neededKind = {
        truck: 'road_depot',
        train: 'rail_depot',
        plane: 'hangar',
        boat: 'boatyard',
      }[entry.transport];
      for (const wrong of [fleet.road, fleet.rail, fleet.boat, fleet.plane]) {
        if (wrong.kind === neededKind) continue;
        const before = {
          money: state.money,
          nextId: state.nextId,
          count: state.vehicles.length,
        };
        const result = buyVehicle(
          state,
          {
            transport: entry.transport,
            typeId: entry.typeId,
            depotId: wrong.id,
            ...(entry.wagonTypeIds ? { wagonTypeIds: entry.wagonTypeIds } : {}),
          },
          options,
        );
        expect(result.ok).toBe(false);
        expect(result.error).toContain(`needs a ${neededKind}`);
        expect(result.error).toContain(`is a ${wrong.kind}`);
        expect(result.vehicle).toBeUndefined();
        expect(state.money).toBe(before.money);
        expect(state.nextId).toBe(before.nextId);
        expect(state.vehicles.length).toBe(before.count);
      }
    }

    // Missing and unknown depots fail with clear errors.
    const missingDepot = buyVehicle(
      state,
      { transport: 'plane', typeId: 'sky_hopper', depotId: 0 },
      options,
    );
    expect(missingDepot.ok).toBe(false);
    expect(missingDepot.error).toBe('Buying a plane needs a hangar.');
    const unknownDepot = buyVehicle(
      state,
      { transport: 'boat', typeId: 'river_barge', depotId: 999_999 },
      options,
    );
    expect(unknownDepot.ok).toBe(false);
    expect(unknownDepot.error).toBe('Unknown depot: 999999.');

    // A legacy road depot is a road depot: trains cannot be bought there.
    const trainAtLegacy = buyVehicle(state, {
      transport: 'train',
      typeId: 'yard_shunter',
      depotId: depot.depotId,
    });
    expect(trainAtLegacy.ok).toBe(false);
    expect(trainAtLegacy.error).toBe(
      `Buying a train needs a rail_depot; depot ${depot.depotId} is a road_depot.`,
    );

    // A legacy road depot needs a road on its entry tile before a truck can be delivered.
    const disconnectedId = buildDisconnectedDepot(sim);
    const beforeMoney = state.money;
    const disconnected = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: disconnectedId,
    });
    expect(disconnected.ok).toBe(false);
    expect(disconnected.error).toBe('Depot is not connected: its entry tile needs a road.');
    expect(state.money).toBe(beforeMoney);
    expectValid(sim);
  });

  test('buy rejects bad vehicle requests, routes and groups without changing state', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    buildRoadDepot(sim);
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);
    const before = {
      money: state.money,
      nextId: state.nextId,
      vehicles: JSON.stringify(state.vehicles),
    };

    const expectBuyFail = (request: unknown, text: string, opts: VehicleActionOptions = options): void => {
      const result = buyVehicle(state, request as BuyVehicleRequest, opts);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(text);
      expect(result.vehicle).toBeUndefined();
      expect(state.money).toBe(before.money);
      expect(state.nextId).toBe(before.nextId);
      expect(JSON.stringify(state.vehicles)).toBe(before.vehicles);
    };

    expectBuyFail(null, 'Vehicle request must be an object.');
    expectBuyFail({ transport: 'spaceship', typeId: 'small_truck', depotId: fleet.road.id }, 'Unknown vehicle transport: spaceship.');
    expectBuyFail({ transport: 'truck', typeId: 'ghost_truck', depotId: fleet.road.id }, 'Unknown vehicle type: ghost_truck.');
    expectBuyFail({ transport: 'truck', typeId: 'river_barge', depotId: fleet.road.id }, 'Vehicle type river_barge is a boat, not a truck.');
    expectBuyFail({ transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, name: 42 }, 'Vehicle draft name must be a string.');
    expectBuyFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, wagonTypeIds: ['open_wagon'] },
      'Only train drafts can list wagon type IDs.',
    );
    expectBuyFail(
      { transport: 'train', typeId: 'open_wagon', wagonTypeIds: [], depotId: fleet.rail.id },
      'Train lead type open_wagon must be a locomotive.',
    );
    expectBuyFail(
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: ['yard_shunter'], depotId: fleet.rail.id },
      'Type yard_shunter is not a wagon.',
    );
    expectBuyFail(
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: ['ghost_wagon'], depotId: fleet.rail.id },
      'Unknown wagon type: ghost_wagon.',
    );
    expectBuyFail(
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'],
        depotId: fleet.rail.id,
      },
      'Locomotive yard_shunter can pull at most 3 wagons.',
    );
    expectBuyFail(
      { transport: 'train', typeId: 'yard_shunter', wagonTypeIds: 'open_wagon', depotId: fleet.rail.id },
      'Train vehicle draft needs a wagonTypeIds list.',
    );

    // Routes must exist and match the transport kind; groups must exist.
    const trainRoute = addRoute(state, 'train');
    const truckRoute = addRoute(state, 'truck');
    const group = addGroup(state);
    const afterSetup = {
      money: state.money,
      nextId: state.nextId,
      vehicles: JSON.stringify(state.vehicles),
    };
    const expectRouteFail = (request: unknown, text: string): void => {
      const result = buyVehicle(state, request as BuyVehicleRequest, options);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(text);
      expect(state.money).toBe(afterSetup.money);
      expect(state.nextId).toBe(afterSetup.nextId);
      expect(JSON.stringify(state.vehicles)).toBe(afterSetup.vehicles);
    };
    expectRouteFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, routeId: trainRoute.id },
      `Route ${trainRoute.id} is a train route, not a truck route.`,
    );
    expectRouteFail(
      { transport: 'train', typeId: 'yard_shunter', depotId: fleet.rail.id, routeId: truckRoute.id },
      `Route ${truckRoute.id} is a truck route, not a train route.`,
    );
    expectRouteFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, routeId: 987_654 },
      'Unknown route: 987654.',
    );
    expectRouteFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, groupId: 987_654 },
      'Unknown group: 987654.',
    );
    expectRouteFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, routeId: 0 },
      'Vehicle draft routeId must be a positive integer or null.',
    );
    expectRouteFail(
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, groupId: -1 },
      'Vehicle draft groupId must be a positive integer or null.',
    );

    // A valid route and group still work after all the failures.
    const ok = buyVehicle(
      state,
      {
        transport: 'truck',
        typeId: 'small_truck',
        depotId: fleet.road.id,
        routeId: truckRoute.id,
        groupId: group.id,
      },
      options,
    );
    expect(ok.ok).toBe(true);
    expect(ok.vehicle?.routeId).toBe(truckRoute.id);
    expect(ok.vehicle?.groupId).toBe(group.id);
    expect(group.vehicleIds).toEqual([ok.vehicle!.id]);
    expectValid(sim);
  });

  test('buy fails on insufficient funds and succeeds with exact funds for every transport', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);
    const cases: Array<{
      transport: TransportKind;
      typeId: string;
      wagonTypeIds?: string[];
      depotId: number;
      cost: number;
    }> = [
      { transport: 'truck', typeId: 'small_truck', depotId: fleet.road.id, cost: 3_000 },
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon'],
        depotId: fleet.rail.id,
        cost: 10_200,
      },
      { transport: 'plane', typeId: 'sky_hopper', depotId: fleet.plane.id, cost: 8_000 },
      { transport: 'boat', typeId: 'river_barge', depotId: fleet.boat.id, cost: 7_000 },
    ];

    for (const entry of cases) {
      const request: BuyVehicleRequest = {
        transport: entry.transport,
        typeId: entry.typeId,
        depotId: entry.depotId,
        ...(entry.wagonTypeIds ? { wagonTypeIds: entry.wagonTypeIds } : {}),
      };

      state.money = entry.cost - 1;
      const beforeNext = state.nextId;
      const beforeCount = state.vehicles.length;
      const check = checkBuyVehicle(state, request, options);
      expect(check).toEqual({
        ok: false,
        error: `Not enough money for a ${entry.transport}.`,
        cost: entry.cost,
      });
      const failed = buyVehicle(state, request, options);
      expect(failed.ok).toBe(false);
      expect(failed.error).toBe(`Not enough money for a ${entry.transport}.`);
      expect(failed.cost).toBe(entry.cost);
      expect(failed.vehicle).toBeUndefined();
      expect(state.money).toBe(entry.cost - 1);
      expect(state.nextId).toBe(beforeNext);
      expect(state.vehicles.length).toBe(beforeCount);

      state.money = entry.cost;
      const bought = buyVehicle(state, request, options);
      expect(bought.ok).toBe(true);
      expect(bought.cost).toBe(entry.cost);
      expect(state.money).toBe(0);
      expect(state.vehicles.length).toBe(beforeCount + 1);
      expect(bought.vehicle?.transport).toBe(entry.transport);
      expectValid(sim);
    }
  });

  test('sells vehicles for resale value and removes route and group references safely', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const depot = buildRoadDepot(sim);
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);

    // Fresh truck: resale equals its purchase price.
    const bought = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    expect(bought.ok).toBe(true);
    const truck = bought.vehicle!;
    const moneyAfterBuy = state.money;
    const nextAfterBuy = state.nextId;
    const sellRequest: SellVehicleRequest = { vehicleId: truck.id, depotId: depot.depotId };

    const check = checkSellVehicle(state, sellRequest);
    expect(check).toEqual({ ok: true, resale: 3_000 });
    expect(state.money).toBe(moneyAfterBuy);
    expect(state.vehicles.length).toBe(1);
    expect(state.nextId).toBe(nextAfterBuy);

    const sold = sellVehicle(state, sellRequest);
    expect(sold.ok).toBe(true);
    expect(sold.resale).toBe(3_000);
    expect(sold.vehicle?.id).toBe(truck.id);
    expect(state.money).toBe(moneyAfterBuy + 3_000);
    expect(state.vehicles).toEqual([]);
    expect(state.nextId).toBe(nextAfterBuy);
    expectValid(sim);

    // Selling the same vehicle again fails and changes nothing.
    const again = sellVehicle(state, sellRequest);
    expect(again.ok).toBe(false);
    expect(again.error).toBe(`Unknown vehicle: ${truck.id}.`);
    expect(state.money).toBe(moneyAfterBuy + 3_000);
    expectValid(sim);

    // A used truck is worth less: age, mileage and condition each lower the value.
    const second = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    const used = second.vehicle!;
    expect(used.name).toBe('Small Truck 1');
    used.units[0].condition = 0.5;
    used.units[0].mileage = 5_000;
    used.units[0].ageTicks = 20_000;
    const ageWear = 20_000 / (SETTINGS.ticksPerDay * 365 * 10);
    const expectedUsed = Math.round(3_000 * (1 - (0.75 * (ageWear + 0.5 + 0.5)) / 3));
    expect(getDefaultVehicleResaleValue(used, FLEET_VEHICLE_REGISTRY)).toBe(expectedUsed);
    expect(getVehicleResaleValue(used)).toBe(expectedUsed);
    expect(expectedUsed).toBeLessThan(3_000);
    expect(expectedUsed).toBeGreaterThan(750);

    // A custom resale function gets the vehicle and registry; the result is rounded and clamped.
    const calls: Array<{ id: number; registry: VehicleRegistry }> = [];
    const moneyBeforeUsedSale = state.money;
    const usedSale = sellVehicle(
      state,
      { vehicleId: used.id, depotId: depot.depotId },
      {
        resaleValue: (vehicle, registry) => {
          calls.push({ id: vehicle.id, registry });
          return 1_234.6;
        },
      },
    );
    expect(usedSale.ok).toBe(true);
    expect(usedSale.resale).toBe(1_235);
    expect(state.money).toBe(moneyBeforeUsedSale + 1_235);
    expect(calls).toEqual([{ id: used.id, registry: FLEET_VEHICLE_REGISTRY }]);
    expect(getVehicleResaleValue(used, { resaleValue: () => Number.NaN })).toBe(0);
    expect(getVehicleResaleValue(used, { resaleValue: () => -50 })).toBe(0);
    expect(getVehicleResaleValue(used, { resaleValue: () => 12.6 })).toBe(13);
    expect(getVehicleResaleValue(used, { resaleValue: () => 12.4 })).toBe(12);

    // A train is valued unit by unit; a fresh consist sells for loco plus wagons.
    const trainRoute = addRoute(state, 'train');
    const trainGroup = addGroup(state);
    linkRouteToGroup(trainRoute, trainGroup);
    const trainBought = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: fleet.rail.id,
        routeId: trainRoute.id,
        groupId: trainGroup.id,
      },
      options,
    );
    expect(trainBought.ok).toBe(true);
    const train = trainBought.vehicle!;
    expect(getDefaultVehicleResaleValue(train, TEST_REGISTRY)).toBe(12_600);
    train.units[0].condition = 0.5;
    train.units[1].condition = 0.5;
    train.units[1].mileage = 1_000;
    train.units[1].ageTicks = 7_300;
    const usedTrainValue = getDefaultVehicleResaleValue(train, TEST_REGISTRY);
    expect(usedTrainValue).toBeLessThan(12_600);
    expect(usedTrainValue).toBeGreaterThan(0);
    const moneyBeforeTrainSale = state.money;
    const trainSale = sellVehicle(
      state,
      { vehicleId: train.id, depotId: fleet.rail.id },
      options,
    );
    expect(trainSale.ok).toBe(true);
    expect(trainSale.resale).toBe(usedTrainValue);
    expect(state.money).toBe(moneyBeforeTrainSale + usedTrainValue);
    expect(trainGroup.vehicleIds).toEqual([]);
    expect(trainGroup.routeIds).toEqual([trainRoute.id]);
    expect(state.routes).toContain(trainRoute);
    expectValid(sim);

    // Selling one of two trucks on a shared route keeps the route, the group and the other truck.
    const sharedRoute = addRoute(state, 'truck');
    const sharedGroup = addGroup(state);
    linkRouteToGroup(sharedRoute, sharedGroup);
    const first = buyVehicle(
      state,
      { transport: 'truck', typeId: 'small_truck', depotId: depot.depotId, routeId: sharedRoute.id, groupId: sharedGroup.id },
    ).vehicle!;
    const secondTruck = buyVehicle(
      state,
      { transport: 'truck', typeId: 'small_truck', depotId: depot.depotId, routeId: sharedRoute.id, groupId: sharedGroup.id },
    ).vehicle!;
    expect(sharedGroup.vehicleIds).toEqual([first.id, secondTruck.id]);
    const firstSale = sellVehicle(state, { vehicleId: first.id, depotId: depot.depotId });
    expect(firstSale.ok).toBe(true);
    expect(sharedGroup.vehicleIds).toEqual([secondTruck.id]);
    expect(sharedGroup.routeIds).toEqual([sharedRoute.id]);
    expect(sharedRoute.groupId).toBe(sharedGroup.id);
    expect(secondTruck.routeId).toBe(sharedRoute.id);
    expect(secondTruck.groupId).toBe(sharedGroup.id);
    expect(state.routes).toContain(sharedRoute);
    expect(state.groups).toContain(sharedGroup);
    expect(state.vehicles.some((v) => v.id === first.id)).toBe(false);
    expectValid(sim);

    // Selling the last truck on the route leaves the shared route plan and group in place.
    const lastSale = sellVehicle(state, { vehicleId: secondTruck.id, depotId: depot.depotId });
    expect(lastSale.ok).toBe(true);
    expect(sharedGroup.vehicleIds).toEqual([]);
    expect(sharedGroup.routeIds).toEqual([sharedRoute.id]);
    expect(state.routes).toContain(sharedRoute);
    expectValid(sim);

    // Planes and boats sell at their own depot kinds; wrong depots fail and name the needed kind.
    const plane = buyVehicle(
      state,
      { transport: 'plane', typeId: 'sky_hopper', depotId: fleet.plane.id },
      options,
    ).vehicle!;
    const boat = buyVehicle(
      state,
      { transport: 'boat', typeId: 'river_barge', depotId: fleet.boat.id },
      options,
    ).vehicle!;
    const beforeWrong = { money: state.money, count: state.vehicles.length };
    const planeAtBoatyard = sellVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.boat.id },
      options,
    );
    expect(planeAtBoatyard.ok).toBe(false);
    expect(planeAtBoatyard.error).toBe(
      `Selling a plane needs a hangar; depot ${fleet.boat.id} is a boatyard.`,
    );
    const boatNoDepot = sellVehicle(
      state,
      { vehicleId: boat.id, depotId: 0 },
      options,
    );
    expect(boatNoDepot.ok).toBe(false);
    expect(boatNoDepot.error).toBe('Selling a boat needs a boatyard.');
    const boatUnknownDepot = sellVehicle(
      state,
      { vehicleId: boat.id, depotId: 999_999 },
      options,
    );
    expect(boatUnknownDepot.ok).toBe(false);
    expect(boatUnknownDepot.error).toBe('Unknown depot: 999999.');
    expect(state.money).toBe(beforeWrong.money);
    expect(state.vehicles.length).toBe(beforeWrong.count);

    const moneyBeforePlaneSale = state.money;
    const planeSale = sellVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      options,
    );
    expect(planeSale.ok).toBe(true);
    expect(planeSale.resale).toBe(8_000);
    expect(state.money).toBe(moneyBeforePlaneSale + 8_000);
    const moneyBeforeBoatSale = state.money;
    const boatSale = sellVehicle(
      state,
      { vehicleId: boat.id, depotId: fleet.boat.id },
      options,
    );
    expect(boatSale.ok).toBe(true);
    expect(boatSale.resale).toBe(7_000);
    expect(state.money).toBe(moneyBeforeBoatSale + 7_000);
    expect(state.vehicles).toEqual([]);
    expectValid(sim);

    // Bad sale requests fail without changing state.
    const beforeBad = { money: state.money, nextId: state.nextId };
    const badRequests: Array<[unknown, string]> = [
      [null, 'Vehicle sale request must be an object.'],
      [{ vehicleId: 0, depotId: depot.depotId }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 1.5, depotId: depot.depotId }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: '1', depotId: depot.depotId }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 999_999, depotId: depot.depotId }, 'Unknown vehicle: 999999.'],
    ];
    for (const [request, text] of badRequests) {
      const result = sellVehicle(state, request as SellVehicleRequest);
      expect(result.ok).toBe(false);
      expect(result.error).toBe(text);
    }
    expect(state.money).toBe(beforeBad.money);
    expect(state.nextId).toBe(beforeBad.nextId);
    expectValid(sim);
  });

  test('selling the legacy truck mirror clears state.truck and does not recreate the truck', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const roadTile = findFreeTile(sim);
    expect(sim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    expect(sim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    expect(state.truck).not.toBeNull();
    const depot = buildRoadDepot(sim);
    const mirror = syncFleetTruck(state);
    expect(mirror).not.toBeNull();
    if (!mirror) return;
    expect(state.vehicles.length).toBe(1);
    expect(state.routes.length).toBe(1);
    expect(state.groups.length).toBe(1);

    const moneyBefore = state.money;
    const sold = sellVehicle(state, { vehicleId: mirror.id, depotId: depot.depotId });
    expect(sold.ok).toBe(true);
    expect(sold.resale).toBe(3_000);
    expect(sold.vehicle?.id).toBe(mirror.id);
    expect(state.money).toBe(moneyBefore + 3_000);
    expect(state.truck).toBeNull();
    expect(findTruckMirror(state)).toBeNull();
    expect(state.vehicles).toEqual([]);
    expect(state.groups[0].vehicleIds).toEqual([]);
    expectValid(sim);

    // Ticking does not bring the sold legacy truck back.
    for (let k = 0; k < 25; k++) sim.tick();
    expect(state.truck).toBeNull();
    expect(state.vehicles).toEqual([]);
    expect(findTruckMirror(state)).toBeNull();
    expectValid(sim);
  });

  test('clones a train with its consist recipe and route but not its path or cargo', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);
    const station = addStation(sim);
    const route = addRoute(state, 'train', station);
    const group = addGroup(state);
    linkRouteToGroup(route, group);

    const bought = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: fleet.rail.id,
        name: 'Original Train',
        routeId: route.id,
        groupId: group.id,
      },
      options,
    );
    expect(bought.ok).toBe(true);
    const source = bought.vehicle!;
    expect(source.currentOrder).toBe(0);
    expect(group.vehicleIds).toEqual([source.id]);

    // Make the source used, loaded and driving. The clone must not copy any of this.
    source.units[0].condition = 0.7;
    source.units[0].ageTicks = 50;
    source.units[1].condition = 0.5;
    source.units[1].mileage = 100;
    source.units[1].ageTicks = 50;
    source.units[1].cargo = { typeId: 'grain', amount: 15 };
    source.units[2].cargo = { typeId: 'flour', amount: 5 };
    source.status = 'driving';
    source.tile = { x: 0, y: 0 };
    source.lastDir = { dx: 1, dy: 0 };
    source.path = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
    ];
    source.pathIndex = 0;
    source.progress = 0.25;
    source.tripDistance = 12;
    source.tripTicks = 30;
    source.ticksActive = 80;
    source.trips = 3;
    source.incomeTotal = 900;
    source.runningCostTotal = 120;
    source.alert = 'Check';
    const sourceSnapshot = JSON.stringify(source);
    expectValid(sim);

    const cloneRequest: CloneVehicleRequest = { vehicleId: source.id, depotId: fleet.rail.id };
    const moneyBefore = state.money;
    const nextBefore = state.nextId;
    const check = checkCloneVehicle(state, cloneRequest, options);
    expect(check).toEqual({ ok: true, cost: 12_600 });
    expect(state.money).toBe(moneyBefore);
    expect(state.nextId).toBe(nextBefore);
    expect(state.vehicles.length).toBe(1);
    expect(JSON.stringify(source)).toBe(sourceSnapshot);

    const cloned = cloneVehicle(state, cloneRequest, options);
    expect(cloned.ok).toBe(true);
    expect(cloned.cost).toBe(12_600);
    const copy = cloned.vehicle;
    expect(copy).toBeDefined();
    if (!copy) return;

    expect(copy.id).not.toBe(source.id);
    expect(copy.id).toBeGreaterThanOrEqual(nextBefore);
    expect(state.money).toBe(moneyBefore - 12_600);
    expect(copy.name).toBe('Yard Shunter 1');
    expect(copy.transport).toBe('train');
    expect(copy.typeId).toBe('yard_shunter');
    expect(copy.units.map((u) => u.typeId)).toEqual(['yard_shunter', 'open_wagon', 'van_wagon']);
    expect(copy.units.length).toBe(source.units.length);
    const sourceUnitIds = new Set(source.units.map((u) => u.id));
    for (const unit of copy.units) {
      expectFreshUnit(unit, unit.typeId);
      expect(sourceUnitIds.has(unit.id)).toBe(false);
      expect(unit.id).toBeGreaterThan(copy.id);
    }
    expect(new Set(copy.units.map((u) => u.id)).size).toBe(3);

    // Recipe and route are copied; live path, cargo and counters are not.
    expect(copy.routeId).toBe(route.id);
    expect(copy.groupId).toBe(group.id);
    expect(copy.currentOrder).toBe(0);
    expect(copy.tile).toEqual({ x: 11, y: 10 });
    expect(copy.lastDir).toEqual({ dx: 0, dy: 0 });
    expect(copy.status).toBe('idle');
    expect(copy.path).toEqual([]);
    expect(copy.pathIndex).toBe(0);
    expect(copy.progress).toBe(0);
    expect(copy.dwellTicks).toBe(0);
    expect(copy.dwellReason).toBeNull();
    expect(copy.alert).toBeNull();
    expect(copy.tripDistance).toBe(0);
    expect(copy.tripTicks).toBe(0);
    expect(copy.ticksActive).toBe(0);
    expect(copy.trips).toBe(0);
    expect(copy.incomeTotal).toBe(0);
    expect(copy.runningCostTotal).toBe(0);
    expect(group.vehicleIds).toEqual([source.id, copy.id]);
    expect(JSON.stringify(source)).toBe(sourceSnapshot);
    expectValid(sim);

    // Route and group can be overridden; a blank name picks the next automatic name.
    const detached = cloneVehicle(
      state,
      { vehicleId: source.id, depotId: fleet.rail.id, name: 'Copy Two', routeId: null, groupId: null },
      options,
    );
    expect(detached.ok).toBe(true);
    expect(detached.vehicle?.name).toBe('Copy Two');
    expect(detached.vehicle?.routeId).toBeNull();
    expect(detached.vehicle?.groupId).toBeNull();
    expect(detached.vehicle?.currentOrder).toBe(-1);
    expect(detached.vehicle?.path).toEqual([]);
    expect(group.vehicleIds).toEqual([source.id, copy.id]);
    state.money = 50_000;
    const autoNamed = cloneVehicle(
      state,
      { vehicleId: source.id, depotId: fleet.rail.id, name: '  ' },
      options,
    );
    expect(autoNamed.ok).toBe(true);
    expect(autoNamed.vehicle?.name).toBe('Yard Shunter 2');
    expect(autoNamed.vehicle?.routeId).toBe(route.id);
    expectValid(sim);

    // A train clone needs a rail depot.
    const beforeWrongDepot = { money: state.money, nextId: state.nextId, count: state.vehicles.length };
    const trainAtHangar = cloneVehicle(
      state,
      { vehicleId: source.id, depotId: fleet.plane.id },
      options,
    );
    expect(trainAtHangar.ok).toBe(false);
    expect(trainAtHangar.error).toBe(
      `Cloning a train needs a rail_depot; depot ${fleet.plane.id} is a hangar.`,
    );
    expect(state.money).toBe(beforeWrongDepot.money);
    expect(state.nextId).toBe(beforeWrongDepot.nextId);
    expect(state.vehicles.length).toBe(beforeWrongDepot.count);

    // Insufficient funds fail without changing state.
    state.money = 12_599;
    const beforeFail = { nextId: state.nextId, count: state.vehicles.length };
    const poor = cloneVehicle(state, cloneRequest, options);
    expect(poor.ok).toBe(false);
    expect(poor.error).toBe('Not enough money for a train.');
    expect(poor.cost).toBe(12_600);
    expect(poor.vehicle).toBeUndefined();
    expect(state.money).toBe(12_599);
    expect(state.nextId).toBe(beforeFail.nextId);
    expect(state.vehicles.length).toBe(beforeFail.count);
    expectValid(sim);
  });

  test('clones trucks, planes and boats and checks clone depot kinds and errors', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);

    // Truck with route and group: the clone copies both and starts empty.
    const truckRoute = addRoute(state, 'truck');
    const truckGroup = addGroup(state);
    linkRouteToGroup(truckRoute, truckGroup);
    const truck = buyVehicle(
      state,
      {
        transport: 'truck',
        typeId: 'small_truck',
        depotId: fleet.road.id,
        routeId: truckRoute.id,
        groupId: truckGroup.id,
      },
      options,
    ).vehicle!;
    truck.units[0].cargo = { typeId: 'grain', amount: 4 };
    truck.units[0].condition = 0.6;
    truck.units[0].mileage = 250;
    truck.trips = 2;
    truck.incomeTotal = 400;
    const moneyBeforeTruckClone = state.money;
    const truckClone = cloneVehicle(
      state,
      { vehicleId: truck.id, depotId: fleet.road.id },
      options,
    );
    expect(truckClone.ok).toBe(true);
    expect(truckClone.cost).toBe(3_000);
    expect(state.money).toBe(moneyBeforeTruckClone - 3_000);
    const truckCopy = truckClone.vehicle!;
    expect(truckCopy.name).toBe('Small Truck 2');
    expect(truckCopy.transport).toBe('truck');
    expect(truckCopy.typeId).toBe('small_truck');
    expect(truckCopy.units.length).toBe(1);
    expectFreshUnit(truckCopy.units[0], 'small_truck');
    expect(truckCopy.routeId).toBe(truckRoute.id);
    expect(truckCopy.groupId).toBe(truckGroup.id);
    expect(truckCopy.tile).toEqual({ x: 16, y: 9 });
    expect(truckCopy.status).toBe('idle');
    expect(truckCopy.path).toEqual([]);
    expect(truckCopy.trips).toBe(0);
    expect(truckCopy.incomeTotal).toBe(0);
    expect(truckGroup.vehicleIds).toEqual([truck.id, truckCopy.id]);
    expect(truck.units[0].cargo).toEqual({ typeId: 'grain', amount: 4 });
    expectValid(sim);

    // Plane and boat clones at their own depots.
    const plane = buyVehicle(
      state,
      { transport: 'plane', typeId: 'sky_hopper', depotId: fleet.plane.id },
      options,
    ).vehicle!;
    const boat = buyVehicle(
      state,
      { transport: 'boat', typeId: 'river_barge', depotId: fleet.boat.id },
      options,
    ).vehicle!;
    const moneyBeforePlaneClone = state.money;
    const planeClone = cloneVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      options,
    );
    expect(planeClone.ok).toBe(true);
    expect(planeClone.cost).toBe(8_000);
    expect(state.money).toBe(moneyBeforePlaneClone - 8_000);
    expect(planeClone.vehicle?.name).toBe('Sky Hopper 2');
    expect(planeClone.vehicle?.transport).toBe('plane');
    expect(planeClone.vehicle?.units.length).toBe(1);
    expectFreshUnit(planeClone.vehicle!.units[0], 'sky_hopper');
    expect(planeClone.vehicle?.routeId).toBeNull();
    expect(planeClone.vehicle?.groupId).toBeNull();
    expect(planeClone.vehicle?.tile).toEqual({ x: 13, y: 10 });

    const moneyBeforeBoatClone = state.money;
    const boatClone = cloneVehicle(
      state,
      { vehicleId: boat.id, depotId: fleet.boat.id },
      options,
    );
    expect(boatClone.ok).toBe(true);
    expect(boatClone.cost).toBe(7_000);
    expect(state.money).toBe(moneyBeforeBoatClone - 7_000);
    expect(boatClone.vehicle?.name).toBe('River Barge 2');
    expect(boatClone.vehicle?.transport).toBe('boat');
    expect(boatClone.vehicle?.units.length).toBe(1);
    expectFreshUnit(boatClone.vehicle!.units[0], 'river_barge');
    expect(boatClone.vehicle?.tile).toEqual({ x: 12, y: 11 });
    expectValid(sim);

    // Wrong depot kind, missing depot, unknown vehicle and bad requests fail cleanly.
    const before = {
      money: state.money,
      nextId: state.nextId,
      count: state.vehicles.length,
    };
    const planeAtBoatyard = cloneVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.boat.id },
      options,
    );
    expect(planeAtBoatyard.ok).toBe(false);
    expect(planeAtBoatyard.error).toBe(
      `Cloning a plane needs a hangar; depot ${fleet.boat.id} is a boatyard.`,
    );
    const badRequests: Array<[unknown, string]> = [
      [null, 'Vehicle clone request must be an object.'],
      [{ vehicleId: 0, depotId: fleet.rail.id }, 'Vehicle ID must be a positive integer.'],
      [{ vehicleId: 999_999, depotId: fleet.rail.id }, 'Unknown vehicle: 999999.'],
      [{ vehicleId: plane.id, depotId: 0 }, 'Cloning a plane needs a hangar.'],
      [{ vehicleId: plane.id, depotId: 999_999 }, 'Unknown depot: 999999.'],
      [{ vehicleId: plane.id, depotId: fleet.boat.id }, 'Cloning a plane needs a hangar'],
    ];
    for (const [request, text] of badRequests) {
      const result = cloneVehicle(state, request as CloneVehicleRequest, options);
      expect(result.ok).toBe(false);
      expect(result.error).toContain(text);
    }
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(state.vehicles.length).toBe(before.count);
    expectValid(sim);
  });

  test('sell falls back to the fleet registry for default resale and rejects unknown unit types', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);
    const truckOnly = createVehicleRegistry(STAGE1_VEHICLE_TYPES);

    // A rail train sold with a truck-only registry is still valued by the fleet registry.
    const train = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon'],
        depotId: fleet.rail.id,
      },
      options,
    ).vehicle!;
    const moneyBeforeTrainSale = state.money;
    const trainSale = sellVehicle(
      state,
      { vehicleId: train.id, depotId: fleet.rail.id },
      { registry: truckOnly, fleetDepots: options.fleetDepots },
    );
    expect(trainSale.ok).toBe(true);
    expect(trainSale.resale).toBe(10_200);
    expect(state.money).toBe(moneyBeforeTrainSale + 10_200);

    // A type that no registry knows fails the sale instead of paying $0.
    const plane = buyVehicle(
      state,
      { transport: 'plane', typeId: 'sky_hopper', depotId: fleet.plane.id },
      options,
    ).vehicle!;
    const before = { money: state.money, nextId: state.nextId, count: state.vehicles.length };
    const unknownCheck = checkSellVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      { registry: truckOnly, fleetDepots: options.fleetDepots },
    );
    expect(unknownCheck.ok).toBe(false);
    expect(unknownCheck.error).toBe('Cannot value vehicle: unknown vehicle type sky_hopper.');
    expect(unknownCheck.resale).toBeUndefined();
    const unknownSale = sellVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      { registry: truckOnly, fleetDepots: options.fleetDepots },
    );
    expect(unknownSale.ok).toBe(false);
    expect(unknownSale.error).toBe('Cannot value vehicle: unknown vehicle type sky_hopper.');
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(state.vehicles.length).toBe(before.count);
    expectValid(sim);

    // A registry that knows the plane values it, and a custom resale hook owns the value.
    const planeSale = sellVehicle(
      state,
      { vehicleId: plane.id, depotId: fleet.plane.id },
      {
        registry: createVehicleRegistry([...STAGE1_VEHICLE_TYPES, SKY_HOPPER]),
        fleetDepots: options.fleetDepots,
      },
    );
    expect(planeSale.ok).toBe(true);
    expect(planeSale.resale).toBe(8_000);
    const boat = buyVehicle(
      state,
      { transport: 'boat', typeId: 'river_barge', depotId: fleet.boat.id },
      options,
    ).vehicle!;
    const moneyBeforeBoatSale = state.money;
    const boatSale = sellVehicle(
      state,
      { vehicleId: boat.id, depotId: fleet.boat.id },
      { resaleValue: () => 500, fleetDepots: options.fleetDepots },
    );
    expect(boatSale.ok).toBe(true);
    expect(boatSale.resale).toBe(500);
    expect(state.money).toBe(moneyBeforeBoatSale + 500);
    expectValid(sim);
  });

  test('malformed fleet depot options are ignored instead of throwing', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const depot = buildRoadDepot(sim);
    const valid = makeFleetDepots();
    const malformed = [
      { id: 9001, kind: 'rail_depot', tile: { x: 10, y: 10 }, orientation: 7, tiles: [] },
      { id: 9002, kind: 'garage', tile: { x: 12, y: 10 }, orientation: 2, tiles: [] },
      { id: 9003, kind: 'hangar', tile: null, orientation: 3, tiles: [] },
      null,
      'not a depot',
    ] as unknown as Depot[];
    const badOptions: VehicleActionOptions = {
      registry: TEST_REGISTRY,
      fleetDepots: malformed,
    };
    const before = { money: state.money, nextId: state.nextId, count: state.vehicles.length };
    const requests: BuyVehicleRequest[] = [
      { transport: 'train', typeId: 'yard_shunter', depotId: 9001 },
      { transport: 'boat', typeId: 'river_barge', depotId: 9002 },
      { transport: 'plane', typeId: 'sky_hopper', depotId: 9003 },
    ];
    for (const request of requests) {
      const check = checkBuyVehicle(state, request, badOptions);
      expect(check).toEqual({ ok: false, error: `Unknown depot: ${request.depotId}.` });
      const result = buyVehicle(state, request, badOptions);
      expect(result.ok).toBe(false);
      expect(result.error).toBe(`Unknown depot: ${request.depotId}.`);
    }
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(state.vehicles.length).toBe(before.count);

    // Valid entries still resolve when mixed with malformed ones.
    const mixedOptions: VehicleActionOptions = {
      registry: TEST_REGISTRY,
      fleetDepots: [
        ...malformed,
        valid.rail,
        valid.boat,
        valid.plane,
        valid.road,
      ],
    };
    const plane = buyVehicle(state, requests[2], mixedOptions);
    expect(plane.ok).toBe(true);
    expect(plane.cost).toBe(8_000);
    expect(plane.vehicle?.tile).toEqual({ x: 13, y: 10 });
    expect(plane.vehicle?.name).toBe('Sky Hopper 1');

    // A legacy depot with an invalid orientation does not throw: it falls back to its own tile
    // as the entry, which has no road, so the truck buy fails as disconnected.
    const legacyDepot = state.depots.find((d) => d.id === depot.depotId)!;
    legacyDepot.orientation = 9 as typeof legacyDepot.orientation;
    const legacyBad = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    expect(legacyBad.ok).toBe(false);
    expect(legacyBad.error).toBe('Depot is not connected: its entry tile needs a road.');
    legacyDepot.orientation = 0;
    const legacyGood = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    });
    expect(legacyGood.ok).toBe(true);
    expect(legacyGood.vehicle?.tile).toEqual(depot.entryTile);
    expectValid(sim);
  });

  test('next automatic vehicle names follow the highest number for the type', () => {
    expect(nextVehicleName([], 'Small Truck')).toBe('Small Truck 1');
    const vehicles = [
      { name: 'Small Truck 1' },
      { name: 'Small Truck 4' },
      { name: 'Small Truck X' },
      { name: 'Small Truck 2' },
      { name: 'City Van 9' },
      { name: 'Small Truck' },
    ] as unknown as VehicleState[];
    expect(nextVehicleName(vehicles, 'Small Truck')).toBe('Small Truck 5');
    expect(nextVehicleName(vehicles, 'City Van')).toBe('City Van 10');
    expect(nextVehicleName(vehicles, 'Yard Shunter')).toBe('Yard Shunter 1');
  });

  test('buy, sell and clone keep v8 saves valid across a round trip', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const depot = buildRoadDepot(sim);
    const fleet = makeFleetDepots();
    const options = makeOptions(fleet);

    const truck = buyVehicle(state, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: depot.depotId,
    }).vehicle!;
    const route = addRoute(state, 'train');
    const group = addGroup(state);
    linkRouteToGroup(route, group);
    const train = buyVehicle(
      state,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: fleet.rail.id,
        routeId: route.id,
        groupId: group.id,
      },
      options,
    ).vehicle!;
    expect(sellVehicle(state, { vehicleId: truck.id, depotId: depot.depotId }).ok).toBe(true);
    const cloned = cloneVehicle(
      state,
      { vehicleId: train.id, depotId: fleet.rail.id },
      options,
    );
    expect(cloned.ok).toBe(true);
    expect(state.vehicles.length).toBe(2);
    expect(group.vehicleIds).toEqual([train.id, cloned.vehicle!.id]);
    expectValid(sim);

    const plain = JSON.parse(JSON.stringify(state)) as GameState;
    expect(validateGameState(plain)).not.toBeNull();
    expect(plain.vehicles.length).toBe(2);
    expect(plain.vehicles.map((v) => v.id)).toEqual([train.id, cloned.vehicle!.id]);
    expect(plain.vehicles[1].units.map((u) => u.typeId)).toEqual([
      'yard_shunter',
      'open_wagon',
      'van_wagon',
    ]);
    expect(plain.routes.length).toBe(1);
    expect(plain.groups.length).toBe(1);
    expect(plain.groups[0].vehicleIds).toEqual([train.id, cloned.vehicle!.id]);
    expect(plain.nextId).toBe(state.nextId);
    expect(plain.money).toBe(state.money);

    const restored = Simulation.newGame(SEED);
    restored.loadState(plain);
    expect(restored.state.vehicles.map((v) => v.id)).toEqual([train.id, cloned.vehicle!.id]);
    expect(validateFleetState(restored.fleet, restored.size)).not.toBeNull();
    const restoredSale = sellVehicle(
      restored.state,
      { vehicleId: cloned.vehicle!.id, depotId: fleet.rail.id },
      options,
    );
    expect(restoredSale.ok).toBe(true);
    expect(restoredSale.resale).toBeGreaterThan(0);
    expect(restored.state.vehicles.map((v) => v.id)).toEqual([train.id]);
    expect(restored.state.groups[0].vehicleIds).toEqual([train.id]);
    expect(validateGameState(restored.state)).not.toBeNull();
  });
});
