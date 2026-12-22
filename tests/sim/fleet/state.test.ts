import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import {
  addVehicle,
  createFleetState,
  findTruckMirror,
  getVehicle,
  parseFleetState,
  removeVehicle,
  serializeFleetState,
  validateFleetState,
  type VehicleInput,
} from '../../../src/sim/fleet/state';
import { Simulation } from '../../../src/sim/simulation';
import type { FleetState } from '../../../src/sim/fleet/types';
import type { OrderLoadRule, RouteOrder } from '../../../src/sim/routes/types';
import type { TileCoord } from '../../../src/sim/types';

function makeOrder(
  id: number,
  stopId: number,
  tile: TileCoord,
  load: OrderLoadRule,
  cargoId: string | null = null,
): RouteOrder {
  return {
    id,
    stopId,
    tile,
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: load === 'wait' ? 40 : 0,
    cargoId,
  };
}

function makeFleet(): { fleet: FleetState; nextId: () => number } {
  let next = 1000;
  const nextId = () => next++;
  const fleet = createFleetState();
  const truckTile = { x: 10, y: 20 };
  const railTile = { x: 11, y: 20 };
  const dockTile = { x: 12, y: 20 };
  const airportTile = { x: 13, y: 20 };

  fleet.stops.push(
    { id: 10, kind: 'truck_stop', name: 'Farm stop', tile: truckTile, orientation: 0, tiles: [truckTile], bays: 1, industryId: 1 },
    {
      id: 11,
      kind: 'rail_station',
      name: 'Farm rail',
      tile: railTile,
      orientation: 1,
      tiles: [railTile, { x: 11, y: 21 }],
      bays: 2,
      industryId: null,
    },
    { id: 12, kind: 'dock', name: 'River dock', tile: dockTile, orientation: 2, tiles: [dockTile], bays: 1, industryId: null },
    {
      id: 13,
      kind: 'airport',
      name: 'Valley airstrip',
      tile: airportTile,
      orientation: 3,
      tiles: [airportTile, { x: 14, y: 20 }, { x: 13, y: 21 }, { x: 14, y: 21 }],
      bays: 2,
      industryId: null,
    },
  );

  fleet.depots.push(
    { id: 20, kind: 'road_depot', tile: { x: 5, y: 5 }, orientation: 0, tiles: [{ x: 5, y: 5 }] },
    { id: 21, kind: 'rail_depot', tile: { x: 6, y: 5 }, orientation: 0, tiles: [{ x: 6, y: 5 }, { x: 7, y: 5 }] },
    { id: 22, kind: 'boatyard', tile: { x: 8, y: 5 }, orientation: 0, tiles: [{ x: 8, y: 5 }] },
    { id: 23, kind: 'hangar', tile: { x: 9, y: 5 }, orientation: 0, tiles: [{ x: 9, y: 5 }] },
  );

  fleet.groups.push({
    id: 40,
    name: 'Grain chain',
    routeIds: [30, 31],
    vehicleIds: [],
    sharedOrders: null,
    color: 0x2f8f83,
  });

  fleet.routes.push(
    {
      id: 30,
      name: 'Farm to hub',
      transport: 'truck',
      orders: [makeOrder(60, 10, truckTile, 'full'), makeOrder(61, 11, railTile, 'transfer', 'grain')],
      groupId: 40,
    },
    {
      id: 31,
      name: 'Hub to market',
      transport: 'train',
      orders: [makeOrder(62, 11, railTile, 'load'), makeOrder(63, 10, truckTile, 'noLoad')],
      groupId: 40,
    },
    {
      id: 32,
      name: 'River grain',
      transport: 'boat',
      orders: [makeOrder(64, 12, dockTile, 'wait'), makeOrder(65, 10, truckTile, 'skip')],
      groupId: null,
    },
    {
      id: 33,
      name: 'Air mail',
      transport: 'plane',
      orders: [makeOrder(66, 13, airportTile, 'load'), makeOrder(67, 12, dockTile, 'noLoad')],
      groupId: null,
    },
  );

  fleet.cargoLots.push(
    { id: 500, cargoId: 'grain', amount: 68, ageTicks: 12, sourceId: 1, stopId: 11, ownerCompanyId: 1 },
    { id: 501, cargoId: 'flour', amount: 20, ageTicks: 3, sourceId: 2, stopId: 11, ownerCompanyId: 1 },
  );

  fleet.unlocks = {
    unlockedTypeIds: ['small_truck', 'freight_hauler', 'river_barge', 'sky_hopper'],
    milestones: { deliveries: 30, routes: 4, 'ownedByTransport.train': 10 },
    completedContracts: [],
  };

  return { fleet, nextId };
}

function buildFleet(): { fleet: FleetState; nextId: () => number } {
  const { fleet, nextId } = makeFleet();

  // 100 trucks, each with its own cargo, counters and route progress.
  for (let i = 0; i < 100; i++) {
    addVehicle(
      fleet,
      {
        name: `Small Truck ${i + 1}`,
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        groupId: i === 0 ? 40 : null,
        tile: { x: 10, y: 10 + (i % 10) },
        lastDir: { dx: 1, dy: 0 },
        units: [
          {
            typeId: 'small_truck',
            condition: 1 - (i % 5) * 0.05,
            mileage: i * 3,
            cargo: { typeId: 'grain', amount: (i % 10) + 1 },
          },
        ],
        tripDistance: i,
        tripTicks: i * 2,
        ticksActive: i * 20,
        trips: i,
        incomeTotal: i * 100,
        runningCostTotal: i * 25,
      },
      nextId,
    );
  }

  // 10 trains, each a locomotive plus 5 wagons.
  for (let i = 0; i < 10; i++) {
    addVehicle(
      fleet,
      {
        name: `Freight Hauler ${i + 1}`,
        transport: 'train',
        typeId: 'freight_hauler',
        routeId: 31,
        groupId: i === 0 ? 40 : null,
        tile: { x: 11, y: 10 + i },
        units: [
          { typeId: 'freight_hauler', cargo: { typeId: 'grain', amount: 20 } },
          { typeId: 'open_wagon', cargo: { typeId: 'grain', amount: 10 } },
          { typeId: 'van_wagon', cargo: null },
          { typeId: 'open_wagon', cargo: { typeId: 'grain', amount: 10 } },
          { typeId: 'van_wagon', cargo: { typeId: 'flour', amount: 15 } },
          { typeId: 'open_wagon', cargo: null },
        ],
      },
      nextId,
    );
  }

  // 5 boats and 5 planes.
  for (let i = 0; i < 5; i++) {
    addVehicle(
      fleet,
      {
        name: `River Barge ${i + 1}`,
        transport: 'boat',
        typeId: 'river_barge',
        routeId: 32,
        tile: { x: 12, y: 10 + i },
        units: [{ typeId: 'river_barge', cargo: { typeId: 'grain', amount: 40 } }],
      },
      nextId,
    );
    addVehicle(
      fleet,
      {
        name: `Sky Hopper ${i + 1}`,
        transport: 'plane',
        typeId: 'sky_hopper',
        routeId: 33,
        tile: { x: 13, y: 10 + i },
        units: [{ typeId: 'sky_hopper', cargo: { typeId: 'mail', amount: 8 } }],
      },
      nextId,
    );
  }

  return { fleet, nextId };
}

function loadRaw(fleet: FleetState): any {
  return JSON.parse(serializeFleetState(fleet));
}

describe('FLT-001 fleet state', () => {
  test('createFleetState starts empty with independent plain JSON unlock state', () => {
    const fleet = createFleetState();
    expect(fleet.vehicles).toEqual([]);
    expect(fleet.routes).toEqual([]);
    expect(fleet.groups).toEqual([]);
    expect(fleet.stops).toEqual([]);
    expect(fleet.depots).toEqual([]);
    expect(fleet.cargoLots).toEqual([]);
    expect(fleet.unlocks).toEqual({ unlockedTypeIds: [], milestones: {}, completedContracts: [] });

    const second = createFleetState();
    fleet.unlocks.unlockedTypeIds.push('small_truck');
    fleet.unlocks.milestones.deliveries = 1;
    expect(second.unlocks.unlockedTypeIds).toEqual([]);
    expect(second.unlocks.milestones).toEqual({});

    expect(JSON.parse(JSON.stringify(fleet))).toEqual(fleet);
    expect(validateFleetState(createFleetState())).not.toBeNull();
  });

  test('add, lookup and remove vehicles with stable IDs and group cleanup', () => {
    const { fleet, nextId } = makeFleet();

    const truck = addVehicle(
      fleet,
      {
        name: 'Small Truck 1',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        groupId: 40,
        tile: { x: 5, y: 5 },
        units: [{ typeId: 'small_truck', cargo: { typeId: 'grain', amount: 4 } }],
      },
      nextId,
    );
    expect(truck.id).toBe(1000);
    expect(truck.units[0].id).toBe(1001);
    expect(truck.currentOrder).toBe(0);
    expect(truck.status).toBe('idle');
    expect(truck.alert).toBeNull();
    expect(getVehicle(fleet, truck.id)).toBe(truck);
    expect(getVehicle(fleet, 9999)).toBeNull();
    expect(fleet.vehicles.length).toBe(1);
    expect(fleet.groups[0].vehicleIds).toEqual([1000]);

    const train = addVehicle(
      fleet,
      {
        name: 'Freight Hauler 1',
        transport: 'train',
        typeId: 'freight_hauler',
        units: [{ typeId: 'freight_hauler' }, { typeId: 'open_wagon' }, { typeId: 'van_wagon' }],
        routeId: 31,
        groupId: 40,
        tile: { x: 6, y: 6 },
      },
      nextId,
    );
    expect(train.id).toBe(1002);
    expect(train.units.map((u) => u.id)).toEqual([1003, 1004, 1005]);
    expect(train.units.map((u) => u.typeId)).toEqual(['freight_hauler', 'open_wagon', 'van_wagon']);
    expect(train.units[0].typeId).toBe(train.typeId);
    expect(getVehicle(fleet, train.id)).toBe(train);
    expect(fleet.groups[0].vehicleIds).toEqual([1000, 1002]);

    const removed = removeVehicle(fleet, truck.id);
    expect(removed).toBe(truck);
    expect(getVehicle(fleet, truck.id)).toBeNull();
    expect(fleet.vehicles.map((v) => v.id)).toEqual([1002]);
    expect(fleet.groups[0].vehicleIds).toEqual([1002]);
    expect(removeVehicle(fleet, truck.id)).toBeNull();

    // The allocator never reuses the removed vehicle's IDs.
    const next = addVehicle(
      fleet,
      {
        name: 'Small Truck 2',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        tile: { x: 5, y: 5 },
      },
      nextId,
    );
    expect(next.id).toBe(1006);
    expect(next.units[0].id).toBe(1007);
    expect(next.id).not.toBe(truck.id);
    expect(next.units.length).toBe(1);
    expect(next.units[0].cargo).toBeNull();
    expect(fleet.vehicles.map((v) => v.id)).toEqual([1002, 1006]);
  });

  test('addVehicle fills per-truck defaults and keeps explicit state', () => {
    const { fleet, nextId } = makeFleet();
    const truck = addVehicle(
      fleet,
      {
        name: 'Small Truck 1',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        tile: { x: 5, y: 5 },
        units: [{ typeId: 'small_truck', cargo: { typeId: 'grain', amount: 4 } }],
      },
      nextId,
    );
    expect(truck).toEqual({
      id: 1000,
      name: 'Small Truck 1',
      transport: 'truck',
      typeId: 'small_truck',
      units: [
        {
          id: 1001,
          typeId: 'small_truck',
          condition: 1,
          mileage: 0,
          ageTicks: 0,
          cargo: { typeId: 'grain', amount: 4 },
        },
      ],
      routeId: 30,
      groupId: null,
      tile: { x: 5, y: 5 },
      lastDir: { dx: 0, dy: 0 },
      currentOrder: 0,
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
    });

    const parked = addVehicle(
      fleet,
      {
        name: 'Parked Truck',
        transport: 'truck',
        typeId: 'small_truck',
        tile: { x: 6, y: 6 },
      },
      nextId,
    );
    expect(parked.routeId).toBeNull();
    expect(parked.currentOrder).toBe(-1);
    expect(parked.units.length).toBe(1);
    expect(parked.units[0].typeId).toBe('small_truck');

    const dwelling = addVehicle(
      fleet,
      {
        name: 'Dweller',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        tile: { x: 7, y: 7 },
        status: 'dwelling',
        dwellTicks: 20,
        dwellReason: 'dwell',
      },
      nextId,
    );
    expect(dwelling.status).toBe('dwelling');
    expect(dwelling.dwellTicks).toBe(20);
    expect(dwelling.dwellReason).toBe('dwell');

    const moving = addVehicle(
      fleet,
      {
        name: 'Mover',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        tile: { x: 8, y: 8 },
        status: 'driving',
        path: [
          { x: 8, y: 8 },
          { x: 9, y: 8 },
        ],
        pathIndex: 0,
        progress: 0.5,
      },
      nextId,
    );
    expect(moving.status).toBe('driving');
    expect(moving.path.length).toBe(2);
    expect(moving.progress).toBe(0.5);
    expect(validateFleetState(fleet)).not.toBeNull();
  });

  test('addVehicle rejects bad input without changing the fleet', () => {
    const { fleet, nextId } = makeFleet();
    const base: VehicleInput = {
      name: 'Bad',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: 1, y: 1 },
    };

    expect(() => addVehicle(fleet, { ...base, routeId: 999 }, nextId)).toThrow('Unknown route 999.');
    expect(() => addVehicle(fleet, { ...base, groupId: 999 }, nextId)).toThrow('Unknown group 999.');
    expect(() => addVehicle(fleet, { ...base, routeId: 30, currentOrder: 2 }, nextId)).toThrow('out of range');
    expect(() => addVehicle(fleet, { ...base, currentOrder: 0 }, nextId)).toThrow('currentOrder -1');
    expect(() => addVehicle(fleet, { ...base, status: 'driving' }, nextId)).toThrow('not valid');
    expect(() =>
      addVehicle(
        fleet,
        {
          ...base,
          transport: 'train',
          typeId: 'freight_hauler',
          units: [{ typeId: 'van_wagon' }, { typeId: 'van_wagon' }],
        },
        nextId,
      ),
    ).toThrow('not valid');
    expect(() =>
      addVehicle(
        fleet,
        { ...base, units: [{ typeId: 'small_truck' }, { typeId: 'small_truck' }] },
        nextId,
      ),
    ).toThrow('not valid');
    expect(() => addVehicle(fleet, { ...base, tile: { x: -1, y: 0 } }, nextId)).toThrow('not valid');
    expect(() =>
      addVehicle(fleet, { ...base, units: [{ typeId: 'small_truck', cargo: { typeId: 'grain', amount: 1.5 } }] }, nextId),
    ).toThrow('not valid');
    expect(() => addVehicle(fleet, base, () => 0)).toThrow('positive integer');
    expect(() => addVehicle(fleet, base, () => 1.5)).toThrow('positive integer');
    expect(() => addVehicle(fleet, base, () => 10)).toThrow('already used');
    expect(() => addVehicle(fleet, null as unknown as VehicleInput, nextId)).toThrow('missing');
    expect(() => addVehicle(fleet, { ...base, units: [] }, nextId)).toThrow('at least one unit');
    expect(() => addVehicle(fleet, { ...base, units: 'small_truck' as unknown as VehicleInput['units'] }, nextId)).toThrow(
      'must be a list',
    );

    expect(fleet.vehicles).toEqual([]);
    expect(fleet.groups[0].vehicleIds).toEqual([]);
    expect(validateFleetState(fleet)).not.toBeNull();
  });

  test('fleet holds 120 mixed vehicles with stable IDs and per-truck state', () => {
    const { fleet, nextId } = buildFleet();
    expect(fleet.vehicles.length).toBe(120);
    expect(fleet.vehicles.length).toBeGreaterThanOrEqual(100);
    const ids = fleet.vehicles.map((v) => v.id);
    expect(new Set(ids).size).toBe(120);

    const trucks = fleet.vehicles.filter((v) => v.transport === 'truck');
    expect(trucks.length).toBe(100);
    for (const truck of trucks) {
      const index = Number(truck.name.replace('Small Truck ', '')) - 1;
      expect(truck.typeId).toBe('small_truck');
      expect(truck.units.length).toBe(1);
      expect(truck.units[0].typeId).toBe('small_truck');
      expect(truck.units[0].cargo).toEqual({ typeId: 'grain', amount: (index % 10) + 1 });
      expect(truck.routeId).toBe(30);
      expect(truck.currentOrder).toBe(0);
      expect(truck.tripDistance).toBe(index);
      expect(truck.tripTicks).toBe(index * 2);
      expect(truck.ticksActive).toBe(index * 20);
      expect(truck.trips).toBe(index);
      expect(truck.incomeTotal).toBe(index * 100);
      expect(truck.runningCostTotal).toBe(index * 25);
      expect(getVehicle(fleet, truck.id)).toBe(truck);
    }

    const train = fleet.vehicles.find((v) => v.transport === 'train')!;
    expect(train.units.length).toBe(6);
    expect(train.units[0].typeId).toBe('freight_hauler');
    expect(train.units.slice(1).every((u) => u.typeId.endsWith('_wagon'))).toBe(true);
    expect(train.units[1].cargo).toEqual({ typeId: 'grain', amount: 10 });
    expect(new Set(fleet.vehicles.flatMap((v) => v.units.map((u) => u.id))).size).toBe(
      fleet.vehicles.flatMap((v) => v.units.map((u) => u.id)).length,
    );
    expect(fleet.vehicles.filter((v) => v.transport === 'boat').length).toBe(5);
    expect(fleet.vehicles.filter((v) => v.transport === 'plane').length).toBe(5);

    // Adding another truck keeps every existing vehicle ID and state unchanged.
    const late = addVehicle(
      fleet,
      {
        name: 'Late Truck',
        transport: 'truck',
        typeId: 'small_truck',
        routeId: 30,
        tile: { x: 20, y: 20 },
      },
      nextId,
    );
    expect(ids).not.toContain(late.id);
    expect(fleet.vehicles.slice(0, 120).map((v) => v.id)).toEqual(ids);
    expect(fleet.vehicles[0]).toBe(trucks[0]);
    expect(validateFleetState(fleet)).not.toBeNull();
  });

  test('save and load round-trips 100 trucks, orders and cargo with a train consist', () => {
    const { fleet } = buildFleet();
    expect(fleet.vehicles.length).toBe(120);
    const truckIds = fleet.vehicles.filter((v) => v.transport === 'truck').map((v) => v.id);
    expect(truckIds.length).toBe(100);

    const serialized = serializeFleetState(fleet);
    const loaded = parseFleetState(serialized, 64);
    expect(loaded).not.toBeNull();
    if (!loaded) throw new Error('Fleet did not load.');

    expect(loaded).not.toBe(fleet);
    expect(loaded).toEqual(fleet);
    expect(loaded.vehicles.length).toBe(120);

    const trucks = loaded.vehicles.filter((v) => v.transport === 'truck');
    expect(trucks.map((v) => v.id)).toEqual(truckIds);
    for (const [i, truck] of trucks.entries()) {
      const source = fleet.vehicles[i];
      expect(truck.id).toBe(source.id);
      expect(truck.name).toBe(`Small Truck ${i + 1}`);
      expect(truck.routeId).toBe(30);
      expect(truck.currentOrder).toBe(0);
      expect(truck.units[0].id).toBe(source.units[0].id);
      expect(truck.units[0].cargo).toEqual({ typeId: 'grain', amount: (i % 10) + 1 });
      expect(truck.trips).toBe(i);
      expect(getVehicle(loaded, truck.id)).toBe(truck);
    }

    // Orders survive with load rules, wait ticks, stop tiles and cargo filters.
    const truckRoute = loaded.routes.find((r) => r.id === 30)!;
    expect(truckRoute.orders.length).toBe(2);
    expect(truckRoute.orders.map((o) => o.id)).toEqual([60, 61]);
    expect(truckRoute.orders.map((o) => o.load)).toEqual(['full', 'transfer']);
    expect(truckRoute.orders.map((o) => o.stopId)).toEqual([10, 11]);
    expect(truckRoute.orders[1].tile).toEqual({ x: 11, y: 20 });
    expect(truckRoute.orders[1].cargoId).toBe('grain');
    expect(truckRoute.groupId).toBe(40);
    const boatRoute = loaded.routes.find((r) => r.id === 32)!;
    expect(boatRoute.orders[0].load).toBe('wait');
    expect(boatRoute.orders[0].waitTicks).toBe(40);
    expect(loaded.routes.flatMap((r) => r.orders).map((o) => o.id)).toEqual([
      60, 61, 62, 63, 64, 65, 66, 67,
    ]);

    // The train consist and unit cargo survive.
    const train = loaded.vehicles.find((v) => v.transport === 'train')!;
    expect(train.typeId).toBe('freight_hauler');
    expect(train.units.length).toBe(6);
    expect(train.units.map((u) => u.typeId)).toEqual([
      'freight_hauler',
      'open_wagon',
      'van_wagon',
      'open_wagon',
      'van_wagon',
      'open_wagon',
    ]);
    expect(train.units.map((u) => u.cargo)).toEqual([
      { typeId: 'grain', amount: 20 },
      { typeId: 'grain', amount: 10 },
      null,
      { typeId: 'grain', amount: 10 },
      { typeId: 'flour', amount: 15 },
      null,
    ]);

    // Hub cargo, groups, stops, depots and unlocks survive.
    expect(loaded.cargoLots).toEqual(fleet.cargoLots);
    expect(loaded.groups).toEqual(fleet.groups);
    expect(loaded.stops).toEqual(fleet.stops);
    expect(loaded.depots).toEqual(fleet.depots);
    expect(loaded.unlocks).toEqual(fleet.unlocks);

    // The loaded copy is independent from the saved fleet.
    loaded.vehicles[0].units[0].cargo = null;
    expect(fleet.vehicles[0].units[0].cargo).not.toBeNull();
  });

  test('validateFleetState rejects invalid fleet saves', () => {
    const { fleet } = buildFleet();
    const serialized = serializeFleetState(fleet);

    expect(parseFleetState('{bad json')).toBeNull();
    expect(parseFleetState('{"vehicles":[]}')).toBeNull();
    expect(validateFleetState(null)).toBeNull();
    expect(validateFleetState({})).toBeNull();
    expect(parseFleetState(serialized, 8)).toBeNull();
    expect(validateFleetState(loadRaw(fleet), 0)).toBeNull();

    // Duplicate IDs, both within one list and across lists.
    const dupVehicle = loadRaw(fleet);
    dupVehicle.vehicles[1].id = dupVehicle.vehicles[0].id;
    expect(validateFleetState(dupVehicle)).toBeNull();

    const dupUnit = loadRaw(fleet);
    dupUnit.vehicles[1].units[0].id = dupUnit.vehicles[0].units[0].id;
    expect(validateFleetState(dupUnit)).toBeNull();

    const dupOrder = loadRaw(fleet);
    dupOrder.routes[1].orders[0].id = dupOrder.routes[0].orders[0].id;
    expect(validateFleetState(dupOrder)).toBeNull();

    const sharedId = loadRaw(fleet);
    sharedId.vehicles[0].id = sharedId.stops[0].id;
    expect(validateFleetState(sharedId)).toBeNull();

    // Broken references.
    const unknownRoute = loadRaw(fleet);
    unknownRoute.vehicles[0].routeId = 9999;
    expect(validateFleetState(unknownRoute)).toBeNull();

    const unknownGroup = loadRaw(fleet);
    unknownGroup.vehicles[0].groupId = 9999;
    expect(validateFleetState(unknownGroup)).toBeNull();

    const unknownRouteGroup = loadRaw(fleet);
    unknownRouteGroup.routes[2].groupId = 9999;
    expect(validateFleetState(unknownRouteGroup)).toBeNull();

    const missingGroupVehicle = loadRaw(fleet);
    missingGroupVehicle.groups[0].vehicleIds.push(9999);
    expect(validateFleetState(missingGroupVehicle)).toBeNull();

    const missingGroupRoute = loadRaw(fleet);
    missingGroupRoute.groups[0].routeIds.push(9999);
    expect(validateFleetState(missingGroupRoute)).toBeNull();

    const unknownLotStop = loadRaw(fleet);
    unknownLotStop.cargoLots[0].stopId = 9999;
    expect(validateFleetState(unknownLotStop)).toBeNull();

    // Active orders need a stop. Ghost orders may outlive a removed stop.
    const activeNoStop = loadRaw(fleet);
    activeNoStop.routes[0].orders[0].stopId = 9999;
    expect(validateFleetState(activeNoStop)).toBeNull();

    const ghostNoStop = loadRaw(fleet);
    ghostNoStop.routes[0].orders[0].status = 'ghost';
    ghostNoStop.routes[0].orders[0].stopId = 9999;
    expect(validateFleetState(ghostNoStop)).not.toBeNull();

    const waitWithoutTicks = loadRaw(fleet);
    waitWithoutTicks.routes[2].orders[0].waitTicks = 0;
    expect(validateFleetState(waitWithoutTicks)).toBeNull();

    const ticksWithoutWait = loadRaw(fleet);
    ticksWithoutWait.routes[0].orders[0].waitTicks = 10;
    expect(validateFleetState(ticksWithoutWait)).toBeNull();

    // Order progress and current order range.
    const outOfRange = loadRaw(fleet);
    outOfRange.vehicles[0].currentOrder = 2;
    expect(validateFleetState(outOfRange)).toBeNull();

    const noRouteBadOrder = loadRaw(fleet);
    noRouteBadOrder.vehicles[0].routeId = null;
    expect(validateFleetState(noRouteBadOrder)).toBeNull();
    noRouteBadOrder.vehicles[0].currentOrder = -1;
    expect(validateFleetState(noRouteBadOrder)).not.toBeNull();

    // Driving needs a path; non-driving must have no path and progress 0.
    const drivingValid = loadRaw(fleet);
    drivingValid.vehicles[0].status = 'driving';
    drivingValid.vehicles[0].path = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    drivingValid.vehicles[0].pathIndex = 0;
    drivingValid.vehicles[0].progress = 0.5;
    expect(validateFleetState(drivingValid)).not.toBeNull();

    const drivingBadProgress = loadRaw(fleet);
    drivingBadProgress.vehicles[0].status = 'driving';
    drivingBadProgress.vehicles[0].path = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    drivingBadProgress.vehicles[0].pathIndex = 0;
    drivingBadProgress.vehicles[0].progress = 1;
    expect(validateFleetState(drivingBadProgress)).toBeNull();

    const drivingBadIndex = loadRaw(fleet);
    drivingBadIndex.vehicles[0].status = 'driving';
    drivingBadIndex.vehicles[0].path = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    drivingBadIndex.vehicles[0].pathIndex = 1;
    expect(validateFleetState(drivingBadIndex)).toBeNull();

    const idleWithPath = loadRaw(fleet);
    idleWithPath.vehicles[0].path = [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ];
    expect(validateFleetState(idleWithPath)).toBeNull();

    const badStatus = loadRaw(fleet);
    badStatus.vehicles[0].status = 'flying';
    expect(validateFleetState(badStatus)).toBeNull();

    const badTransport = loadRaw(fleet);
    badTransport.vehicles[0].transport = 'spaceship';
    expect(validateFleetState(badTransport)).toBeNull();

    const badDwell = loadRaw(fleet);
    badDwell.vehicles[0].dwellTicks = 10;
    expect(validateFleetState(badDwell)).toBeNull();

    // Units: non-trains hold one unit, the lead unit matches the vehicle type, cargo is whole.
    const twoUnitTruck = loadRaw(fleet);
    twoUnitTruck.vehicles[0].units.push({
      id: 999999,
      typeId: 'small_truck',
      condition: 1,
      mileage: 0,
      ageTicks: 0,
      cargo: null,
    });
    expect(validateFleetState(twoUnitTruck)).toBeNull();

    const badConsist = loadRaw(fleet);
    const rawTrain = badConsist.vehicles.find((v: any) => v.transport === 'train');
    rawTrain.units[0].typeId = 'van_wagon';
    expect(validateFleetState(badConsist)).toBeNull();

    const fractionalCargo = loadRaw(fleet);
    fractionalCargo.vehicles[0].units[0].cargo.amount = 1.5;
    expect(validateFleetState(fractionalCargo)).toBeNull();

    const badCondition = loadRaw(fleet);
    badCondition.vehicles[0].units[0].condition = 1.1;
    expect(validateFleetState(badCondition)).toBeNull();

    // Unlocks must be well-formed.
    const badMilestone = loadRaw(fleet);
    badMilestone.unlocks.milestones.deliveries = -1;
    expect(validateFleetState(badMilestone)).toBeNull();

    const badUnlocked = loadRaw(fleet);
    badUnlocked.unlocks.unlockedTypeIds.push(5);
    expect(validateFleetState(badUnlocked)).toBeNull();

    const missingUnlocks = loadRaw(fleet);
    missingUnlocks.unlocks = null;
    expect(validateFleetState(missingUnlocks)).toBeNull();
  });
});

describe('live truck is a view over fleet state (FLT-045)', () => {
  test('truck, order, cargo and tile writes land in the fleet vehicle, route and unit', () => {
    const sim = Simulation.newGame(2024);
    sim.state.truck = {
      id: 7,
      name: 'Truck 1',
      typeId: SETTINGS.defaultTruckTypeId,
      tile: { x: 1, y: 1 },
      lastDir: { dx: 0, dy: 1 },
      orders: [{ id: 11, stopId: 5, tile: { x: 2, y: 2 }, load: 'load', status: 'active', ghostTicks: 0 }],
      currentOrder: 0,
      path: [],
      pathIndex: 0,
      progress: 0,
      status: 'idle',
      dwellTicks: 0,
      dwellReason: null,
      cargo: null,
      tripDistance: 0,
      tripTicks: 0,
      alert: null,
      ticksActive: 0,
      trips: 0,
      incomeTotal: 0,
      runningCostTotal: 0,
    };
    const vehicle = findTruckMirror(sim.state);
    expect(vehicle).not.toBeNull();
    if (!vehicle) return;
    const route = sim.state.routes.find((entry) => entry.id === vehicle.routeId);
    expect(route).toBeDefined();
    if (!route) return;
    const view = sim.state.truck;
    expect(view).not.toBeNull();
    if (!view) return;
    // The truck ID stays the legacy ID; the fleet vehicle and route order keep their own IDs.
    expect(view.id).toBe(7);
    expect(vehicle.id).not.toBe(7);
    expect(view.orders[0]!.id).toBe(11);
    expect(route.orders[0]!.id).not.toBe(11);

    view.ticksActive = 5;
    view.tile = { x: 3, y: 4 };
    view.cargo = { typeId: 'coal', amount: 2 };
    view.orders[0]!.load = 'full';
    view.orders[0]!.ghostTicks = 3;
    expect(vehicle.ticksActive).toBe(5);
    expect(vehicle.tile).toEqual({ x: 3, y: 4 });
    expect(vehicle.units[0]!.cargo).toEqual({ typeId: 'coal', amount: 2 });
    expect(route.orders[0]!.load).toBe('full');
    expect(route.orders[0]!.ghostTicks).toBe(3);

    // Pushing an order creates the fleet route order and keeps the truck ID mapping.
    view.orders.push({ id: 12, stopId: 6, tile: { x: 4, y: 4 }, load: 'load', status: 'active', ghostTicks: 0 });
    expect(route.orders.length).toBe(2);
    expect(route.orders[1]!.stopId).toBe(6);
    expect(view.orders[1]!.id).toBe(12);
    expect(route.orders[1]!.id).toBeGreaterThan(12);

    // A typeId write also updates the lead unit so the saved fleet stays valid.
    view.typeId = 'box_truck';
    expect(vehicle.typeId).toBe('box_truck');
    expect(vehicle.units[0]!.typeId).toBe('box_truck');

    // Frozen views and frozen order lists still read and serialize like plain data.
    const beforeFreeze = JSON.stringify(view);
    Object.freeze(view.orders);
    Object.freeze(view);
    expect(JSON.stringify(view)).toBe(beforeFreeze);

    // An assigned plain truck object is adopted as the view, keeping its identity.
    const sim2 = Simulation.newGame(2025);
    const plain = JSON.parse(beforeFreeze) as NonNullable<typeof sim2.state.truck>;
    sim2.state.truck = plain;
    expect(sim2.state.truck).toBe(plain);
    Object.freeze(plain.orders);
    Object.freeze(plain);
    expect(JSON.stringify(sim2.state.truck)).toContain('"box_truck"');
  });
});
