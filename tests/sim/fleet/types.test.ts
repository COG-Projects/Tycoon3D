import { describe, expect, test } from 'bun:test';
import {
  CARGO_CLASSES,
  DEPOT_KINDS,
  STOP_KINDS,
  TRANSPORT_KINDS,
  VEHICLE_STATUSES,
  isCargoClass,
  isDepotKind,
  isStopKind,
  isTransportKind,
  isVehicleStatus,
  type CargoLot,
  type Depot,
  type FleetState,
  type Stop,
  type UnlockState,
  type VehicleState,
  type VehicleUnit,
} from '../../../src/sim/fleet/types';
import {
  ORDER_LOAD_RULES,
  isOrderLoadRule,
  type Route,
  type RouteGroup,
  type RouteOrder,
} from '../../../src/sim/routes/types';

function unit(id: number, typeId: string, amount = 0, cargoId = 'grain'): VehicleUnit {
  return {
    id,
    typeId,
    condition: 1,
    mileage: 0,
    ageTicks: 0,
    cargo: amount > 0 ? { typeId: cargoId, amount } : null,
  };
}

function vehicle(
  id: number,
  name: string,
  transport: VehicleState['transport'],
  typeId: string,
  units: VehicleUnit[],
  routeId: number | null,
): VehicleState {
  return {
    id,
    name,
    transport,
    typeId,
    units,
    routeId,
    groupId: null,
    tile: { x: 10, y: 10 },
    lastDir: { dx: 1, dy: 0 },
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
  };
}

function order(id: number, stopId: number, load: RouteOrder['load']): RouteOrder {
  return {
    id,
    stopId,
    tile: { x: stopId, y: 20 },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: load === 'wait' ? 40 : 0,
    cargoId: load === 'transfer' ? 'grain' : null,
  };
}

function sampleFleet(): FleetState {
  const stops: Stop[] = [
    { id: 10, kind: 'truck_stop', name: 'Farm stop', tile: { x: 10, y: 20 }, orientation: 0, tiles: [{ x: 10, y: 20 }], bays: 1, industryId: 1 },
    { id: 11, kind: 'rail_station', name: 'Farm rail', tile: { x: 11, y: 20 }, orientation: 1, tiles: [{ x: 11, y: 20 }, { x: 11, y: 21 }, { x: 11, y: 22 }], bays: 2, industryId: null },
    { id: 12, kind: 'dock', name: 'River dock', tile: { x: 12, y: 20 }, orientation: 2, tiles: [{ x: 12, y: 20 }], bays: 1, industryId: null },
    { id: 13, kind: 'airport', name: 'Valley airstrip', tile: { x: 13, y: 20 }, orientation: 3, tiles: [{ x: 13, y: 20 }, { x: 14, y: 20 }, { x: 13, y: 21 }, { x: 14, y: 21 }], bays: 2, industryId: null },
  ];

  const depots: Depot[] = [
    { id: 20, kind: 'road_depot', tile: { x: 5, y: 5 }, orientation: 0, tiles: [{ x: 5, y: 5 }] },
    { id: 21, kind: 'rail_depot', tile: { x: 6, y: 5 }, orientation: 0, tiles: [{ x: 6, y: 5 }, { x: 7, y: 5 }] },
    { id: 22, kind: 'boatyard', tile: { x: 8, y: 5 }, orientation: 0, tiles: [{ x: 8, y: 5 }] },
    { id: 23, kind: 'hangar', tile: { x: 9, y: 5 }, orientation: 0, tiles: [{ x: 9, y: 5 }] },
  ];

  const routes: Route[] = [
    { id: 30, name: 'Farm to hub', transport: 'truck', orders: [order(60, 10, 'full'), order(61, 11, 'transfer')], groupId: 40 },
    { id: 31, name: 'Hub to market', transport: 'train', orders: [order(62, 11, 'load'), order(63, 10, 'noLoad')], groupId: 40 },
    { id: 32, name: 'River grain', transport: 'boat', orders: [order(64, 12, 'wait'), order(65, 10, 'skip')], groupId: null },
    { id: 33, name: 'Air mail', transport: 'plane', orders: [order(66, 13, 'load'), order(67, 12, 'noLoad')], groupId: null },
  ];

  const vehicles: VehicleState[] = [];
  for (let i = 0; i < 100; i++) {
    const id = 100 + i;
    vehicles.push(vehicle(id, `Small Truck ${i + 1}`, 'truck', 'small_truck', [unit(1000 + i, 'small_truck', i % 10 + 1)], 30));
  }
  for (let i = 0; i < 10; i++) {
    const id = 200 + i;
    const units: VehicleUnit[] = [unit(2000 + i * 10, 'freight_hauler')];
    for (let w = 0; w < 5; w++) units.push(unit(2001 + i * 10 + w, w % 2 === 0 ? 'van_wagon' : 'open_wagon', w === 0 ? 40 : 0));
    vehicles.push(vehicle(id, `Freight Hauler ${i + 1}`, 'train', 'freight_hauler', units, 31));
  }
  for (let i = 0; i < 5; i++) {
    vehicles.push(vehicle(300 + i, `River Barge ${i + 1}`, 'boat', 'river_barge', [unit(3000 + i, 'river_barge')], 32));
  }
  for (let i = 0; i < 5; i++) {
    vehicles.push(vehicle(400 + i, `Sky Hopper ${i + 1}`, 'plane', 'sky_hopper', [unit(4000 + i, 'sky_hopper')], 33));
  }

  const groups: RouteGroup[] = [
    {
      id: 40,
      name: 'Grain to bread',
      routeIds: [30, 31],
      vehicleIds: [100, 200],
      sharedOrders: null,
      color: 0x2f8f83,
    },
  ];

  const cargoLots: CargoLot[] = [
    { id: 500, cargoId: 'grain', amount: 68, ageTicks: 12, sourceId: 1, stopId: 11, ownerCompanyId: 1 },
    { id: 501, cargoId: 'flour', amount: 20, ageTicks: 3, sourceId: 2, stopId: 11, ownerCompanyId: 1 },
  ];

  const unlocks: UnlockState = {
    unlockedTypeIds: ['small_truck', 'yard_shunter', 'freight_hauler'],
    milestones: { deliveries: 30, routes: 4, 'ownedByTransport.train': 10, 'unitsByCargoClass.bulk': 100 },
    completedContracts: [],
  };

  return { vehicles, routes, groups, stops, depots, cargoLots, unlocks };
}

describe('FND-006 fleet and route state types', () => {
  test('kind lists and guards match docs/GAME_DESIGN.md and FLT-015', () => {
    expect([...TRANSPORT_KINDS]).toEqual(['truck', 'train', 'plane', 'boat']);
    expect([...CARGO_CLASSES]).toEqual(['general', 'bulk', 'liquid', 'chilled', 'heavy', 'mail']);
    expect([...STOP_KINDS]).toEqual(['truck_stop', 'rail_station', 'dock', 'airport']);
    expect([...DEPOT_KINDS]).toEqual(['road_depot', 'rail_depot', 'boatyard', 'hangar']);
    expect([...ORDER_LOAD_RULES]).toEqual([
      'load',
      'full',
      'noLoad',
      'skip',
      'wait',
      'transfer',
      'noUnload',
      'skipAlways',
    ]);
    expect(VEHICLE_STATUSES).toContain('paused');

    for (const kind of TRANSPORT_KINDS) expect(isTransportKind(kind)).toBe(true);
    for (const cls of CARGO_CLASSES) expect(isCargoClass(cls)).toBe(true);
    for (const kind of STOP_KINDS) expect(isStopKind(kind)).toBe(true);
    for (const kind of DEPOT_KINDS) expect(isDepotKind(kind)).toBe(true);
    for (const rule of ORDER_LOAD_RULES) expect(isOrderLoadRule(rule)).toBe(true);
    for (const status of VEHICLE_STATUSES) expect(isVehicleStatus(status)).toBe(true);

    expect(isTransportKind('spaceship')).toBe(false);
    expect(isCargoClass('parcels')).toBe(false);
    expect(isStopKind('depot')).toBe(false);
    expect(isDepotKind('station')).toBe(false);
    expect(isOrderLoadRule('unload')).toBe(false);
    expect(isVehicleStatus('crashed')).toBe(false);
  });

  test('a 100+ vehicle mixed fleet holds stable IDs and valid references', () => {
    const fleet = sampleFleet();

    expect(fleet.vehicles.length).toBe(120);
    expect(fleet.vehicles.length).toBeGreaterThanOrEqual(100);

    const vehicleIds = fleet.vehicles.map((v) => v.id);
    expect(new Set(vehicleIds).size).toBe(vehicleIds.length);
    expect(fleet.routes.map((r) => r.id)).toEqual([30, 31, 32, 33]);
    expect(new Set(fleet.stops.map((s) => s.id)).size).toBe(fleet.stops.length);
    expect(new Set(fleet.depots.map((d) => d.id)).size).toBe(fleet.depots.length);
    expect(new Set(fleet.groups.map((g) => g.id)).size).toBe(fleet.groups.length);
    expect(new Set(fleet.cargoLots.map((l) => l.id)).size).toBe(fleet.cargoLots.length);

    const kinds = new Set(fleet.vehicles.map((v) => v.transport));
    expect([...kinds].sort()).toEqual(['boat', 'plane', 'train', 'truck']);

    const routeIds = new Set(fleet.routes.map((r) => r.id));
    const stopIds = new Set(fleet.stops.map((s) => s.id));
    const unitIds = fleet.vehicles.flatMap((v) => v.units.map((u) => u.id));
    expect(new Set(unitIds).size).toBe(unitIds.length);

    for (const v of fleet.vehicles) {
      expect(isTransportKind(v.transport)).toBe(true);
      expect(v.units.length).toBeGreaterThanOrEqual(1);
      expect(v.units[0].typeId).toBe(v.typeId);
      if (v.routeId !== null) expect(routeIds.has(v.routeId)).toBe(true);
      if (v.transport === 'train') {
        expect(v.units.length).toBeGreaterThan(1);
        expect(v.units[0].typeId).toBe('freight_hauler');
        expect(v.units.slice(1).every((u) => u.typeId.endsWith('_wagon'))).toBe(true);
      } else {
        expect(v.units.length).toBe(1);
      }
      for (const u of v.units) {
        expect(u.condition).toBeGreaterThanOrEqual(0);
        expect(u.condition).toBeLessThanOrEqual(1);
        if (u.cargo) expect(Number.isInteger(u.cargo.amount)).toBe(true);
      }
    }

    for (const route of fleet.routes) {
      expect(isTransportKind(route.transport)).toBe(true);
      expect(route.orders.length).toBeGreaterThan(0);
      expect(new Set(route.orders.map((o) => o.id)).size).toBe(route.orders.length);
      for (const o of route.orders) {
        expect(isOrderLoadRule(o.load)).toBe(true);
        expect(stopIds.has(o.stopId)).toBe(true);
        if (o.load === 'wait') expect(o.waitTicks).toBeGreaterThan(0);
      }
    }

    // A group can hold routes of different transport kinds for chain P&L.
    const group = fleet.groups[0];
    expect(group.routeIds.map((id) => fleet.routes.find((r) => r.id === id)?.transport)).toEqual(['truck', 'train']);

    // Hub cargo keeps its amount, age, source and owner.
    for (const lot of fleet.cargoLots) {
      expect(Number.isInteger(lot.amount)).toBe(true);
      expect(lot.stopId !== null && stopIds.has(lot.stopId)).toBe(true);
      expect(lot.ownerCompanyId).toBe(1);
    }

    expect(fleet.unlocks.unlockedTypeIds).toContain('small_truck');
    expect(fleet.unlocks.milestones['ownedByTransport.train']).toBe(10);
    expect(fleet.unlocks.completedContracts).toEqual([]);
  });

  test('the fleet state is plain JSON data and round-trips without loss', () => {
    const fleet = sampleFleet();
    const copy = JSON.parse(JSON.stringify(fleet)) as FleetState;
    expect(copy).toEqual(fleet);
    expect(copy.vehicles[100].transport).toBe('train');
    expect(copy.vehicles[100].units.length).toBe(6);
    expect(copy.routes[0].orders[1].load).toBe('transfer');
  });

  test('a truck vehicle matches the legacy single-truck shape during the transition', () => {
    const truck = vehicle(1, 'Small Truck 1', 'truck', 'small_truck', [unit(1, 'small_truck', 6, 'grain')], null);
    truck.currentOrder = -1;
    truck.status = 'waitingForRoute';
    truck.alert = 'No route.';
    expect(truck.units.length).toBe(1);
    expect(truck.units[0].cargo).toEqual({ typeId: 'grain', amount: 6 });
    expect(truck.routeId).toBeNull();
    expect(truck.status).toBe('waitingForRoute');
  });
});
