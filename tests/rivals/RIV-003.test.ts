import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';
import type { BoatVehicleType, PlaneVehicleType } from '../../src/data/vehicles/types';
import { COSTS } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import {
  addRivalRoute,
  advanceRivalDay,
  buyRivalVehicle,
  createRivalCompany,
  recordRivalDelivery,
  validateRivalCompany,
  type RivalCompanyState,
} from '../../src/sim/rivals/company';
import {
  assignRivalVehicle,
  defaultRivalStopId,
  growRivalFleet,
  manageRivalFleet,
  recoverStuckRivalVehicles,
  replaceWornRivalVehicles,
  respondToRivalLosses,
  rivalVehicleProfit,
  type RivalFleetAction,
} from '../../src/sim/rivals/fleet';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';
import { createUnlockState, createVehicleRegistry } from '../../src/sim/unlocks/registry';

const MONEY = 100_000;

function makeTruckWorld(): GameState {
  const size = 30;
  const heights = new Array<number>(size * size).fill(1);
  const roads = new Array<boolean>(size * size).fill(false);
  for (let x = 0; x < size; x++) roads[10 * size + x] = true;
  const rect = (x: number, y: number): TileCoord[] => [
    { x, y },
    { x: x + 1, y },
    { x, y: y + 1 },
    { x: x + 1, y: y + 1 },
  ];
  const industries: IndustryState[] = [
    { id: 1, typeId: 'farm', tile: { x: 2, y: 5 }, rotation: 0, tiles: rect(2, 5), stock: 0, inputStock: 0 },
    { id: 2, typeId: 'mill', tile: { x: 21, y: 5 }, rotation: 0, tiles: rect(21, 5), stock: 0, inputStock: 0 },
  ];
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights,
    roads,
    money: MONEY,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries,
    towns: [],
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: MONEY, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function addLine(
  company: RivalCompanyState,
  name: string,
  transport: 'truck' | 'train' | 'boat' | 'plane',
  startId = 1,
): ReturnType<typeof addRivalRoute> {
  return addRivalRoute(company, {
    name,
    transport,
    orders: [
      { stopId: startId, tile: { x: 2, y: 5 }, load: 'load', cargoId: 'grain' },
      { stopId: startId + 1, tile: { x: 21, y: 5 }, load: 'noLoad' },
    ],
  });
}

function actionsOf(report: { actions: RivalFleetAction[] }): Array<[string, boolean]> {
  return report.actions.map((action) => [action.kind, action.ok]);
}

function ledgerRefs(company: RivalCompanyState, category: string): number[] {
  return company.ledger
    .filter((entry) => entry.category === category)
    .map((entry) => entry.refId ?? 0);
}

const PLANE_TYPE: PlaneVehicleType = {
  id: 'sky_hopper',
  name: 'Sky Hopper',
  description: 'A small feeder aircraft for short air cargo runs.',
  transport: 'plane',
  vehicleClass: 'feeder',
  era: 1,
  introYear: 2000,
  purchaseCost: 12_000,
  runningCostPerDay: 7,
  speedTilesPerSec: 3.5,
  capacity: 12,
  range: 32,
  minAirport: 'airstrip',
  reliability: 0.9,
  cargoClasses: ['general', 'mail', 'chilled', 'heavy'],
  primaryColor: 0xf2f5f7,
  secondaryColor: 0x2f6fb0,
  unlock: { starter: true, year: null, milestones: [], contract: null },
};

const BOAT_TYPE: BoatVehicleType = {
  id: 'river_barge',
  name: 'River Barge',
  description: 'A shallow-draft barge for bulk and general cargo.',
  transport: 'boat',
  vehicleClass: 'barge',
  era: 1,
  introYear: 2000,
  purchaseCost: 9_000,
  runningCostPerDay: 4.5,
  speedTilesPerSec: 1.8,
  capacity: 30,
  draft: 0,
  reliability: 0.9,
  cargoClasses: ['bulk', 'general'],
  primaryColor: 0x8b5a2b,
  secondaryColor: 0x4a6f8a,
  unlock: { starter: true, year: null, milestones: [], contract: null },
};

const ALL_TRANSPORT_REGISTRY = createVehicleRegistry([
  ...FLEET_VEHICLE_REGISTRY.types,
  PLANE_TYPE,
  BOAT_TYPE,
]);

describe('RIV-003 AI fleet manager', () => {
  test('growth plans a lane, adds a route and buys an assigned vehicle with the rival actions', () => {
    const state = makeTruckWorld();
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: MONEY });
    const before = JSON.stringify(state);

    void before;
    const stateMoney = state.money;
    const stateBuildSpend = state.buildSpend;

    const report = growRivalFleet(state, company, { modes: ['truck'] });

    // RIV-013: growth places real world truck stops and charges the rival ledger through
    // station_build entries; the player cash and buildSpend stay untouched.
    expect(state.stations).toHaveLength(2);
    expect(state.money).toBe(stateMoney);
    expect(state.buildSpend).toBe(stateBuildSpend);
    expect(report.stopsBuilt).toBe(2);
    expect(report.infrastructureSpent).toBe(COSTS.stationBuild * 2);
    expect(report.routesAdded).toBe(1);
    expect(report.bought).toBe(1);
    expect(actionsOf(report)).toEqual([
      ['add_route', true],
      ['buy_vehicle', true],
    ]);
    expect(report.actions[0].cost).toBe(COSTS.stationBuild * 2);
    expect(company.routes).toHaveLength(1);
    const route = company.routes[0];
    expect(route.transport).toBe('truck');
    expect(route.groupId).toBeNull();
    expect(route.orders).toHaveLength(2);
    expect(route.orders[0].load).toBe('load');
    expect(route.orders[0].cargoId).toBe('grain');
    expect(route.orders[1].load).toBe('noLoad');
    expect(route.orders[0].stopId).toBe(state.stations[0].id);
    expect(route.orders[1].stopId).toBe(state.stations[1].id);
    expect(route.orders[0].stopId).not.toBe(route.orders[1].stopId);
    expect(state.stations.map((stop) => stop.id)).toEqual([
      route.orders[0].stopId,
      route.orders[1].stopId,
    ]);
    expect(route.orders[0].tile).toEqual(state.stations[0].tile);
    expect(route.orders[1].tile).toEqual(state.stations[1].tile);
    expect(ledgerRefs(company, 'station_build')).toEqual([
      state.stations[0].id,
      state.stations[1].id,
    ]);
    for (const entry of company.ledger.filter((item) => item.category === 'station_build')) {
      expect(entry.amount).toBe(-COSTS.stationBuild);
    }

    expect(company.vehicles).toHaveLength(1);
    const vehicle = company.vehicles[0];
    expect(vehicle.transport).toBe('truck');
    expect(vehicle.routeId).toBe(route.id);
    expect(vehicle.status).toBe('idle');
    expect(vehicle.alert).toBeNull();
    expect(vehicle.units).toHaveLength(1);
    expect(vehicle.units[0].condition).toBe(1);
    expect(company.cash).toBe(MONEY - COSTS.stationBuild * 2 - (report.actions[1].cost ?? 0));
    expect(report.actions[1].cost).toBeGreaterThan(0);
    expect(ledgerRefs(company, 'vehicle_purchase')).toEqual([vehicle.id]);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('growth keeps the cash reserve and never goes over the route cap', () => {
    const state = makeTruckWorld();
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 50_000 });

    const reserved = growRivalFleet(state, company, {
      modes: ['truck'],
      reserveCash: 49_000,
    });
    expect(reserved.routesAdded).toBe(0);
    expect(reserved.actions).toHaveLength(0);
    expect(company.routes).toHaveLength(0);
    expect(company.vehicles).toHaveLength(0);
    expect(company.cash).toBe(50_000);

    const capped = growRivalFleet(state, company, {
      modes: ['truck'],
      maxNewRoutes: 2,
      maxRoutes: 1,
    });
    expect(capped.routesAdded).toBe(1);
    expect(capped.bought).toBe(1);
    expect(company.routes).toHaveLength(1);

    const again = growRivalFleet(state, company, { modes: ['truck'], maxRoutes: 1 });
    expect(again.routesAdded).toBe(0);
    expect(again.actions).toHaveLength(0);
    expect(company.routes).toHaveLength(1);
    expect(company.vehicles).toHaveLength(1);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('assignment checks the route and transport, clears the alert and resets the order', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 30_000 });
    const truckLine = addLine(company, 'Grain Line', 'truck', 1);
    const railLine = addLine(company, 'Rail Line', 'train', 3);
    expect(truckLine.ok).toBe(true);
    expect(railLine.ok).toBe(true);
    if (!truckLine.ok || !railLine.ok) return;

    const bought = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: 2, y: 10 },
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    const vehicle = bought.vehicle;
    expect(vehicle.routeId).toBeNull();
    vehicle.alert = 'Old alert';
    vehicle.status = 'waitingForRoute';
    vehicle.currentOrder = -1;

    const wrong = assignRivalVehicle(company, vehicle.id, railLine.route.id);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.error).toContain('not a truck');
    expect(vehicle.routeId).toBeNull();

    const missing = assignRivalVehicle(company, vehicle.id, 999);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('Unknown route');
    expect(assignRivalVehicle(company, 999, truckLine.route.id).ok).toBe(false);

    const assigned = assignRivalVehicle(company, vehicle.id, truckLine.route.id);
    expect(assigned).toEqual({ ok: true, vehicle, previousRouteId: null });
    expect(vehicle.routeId).toBe(truckLine.route.id);
    expect(vehicle.currentOrder).toBe(0);
    expect(vehicle.path).toEqual([]);
    expect(vehicle.pathIndex).toBe(0);
    expect(vehicle.progress).toBe(0);
    expect(vehicle.alert).toBeNull();
    expect(vehicle.status).toBe('idle');

    const cleared = assignRivalVehicle(company, vehicle.id, null);
    expect(cleared.ok).toBe(true);
    if (cleared.ok) expect(cleared.previousRouteId).toBe(truckLine.route.id);
    expect(vehicle.routeId).toBeNull();
    expect(vehicle.currentOrder).toBe(-1);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('replacement sells the worn truck and buys a new one on the same route with balanced books', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 30_000 });
    const line = addLine(company, 'Grain Line', 'truck', 1);
    expect(line.ok).toBe(true);
    if (!line.ok) return;
    const bought = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      name: 'Old Faithful',
      routeId: line.route.id,
      tile: { x: 3, y: 10 },
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    const oldVehicle = bought.vehicle;
    oldVehicle.units[0].condition = 0.1;
    const cashBefore = company.cash;

    const report = replaceWornRivalVehicles(company);

    expect(report.replaced).toBe(1);
    expect(report.actions).toHaveLength(1);
    const action = report.actions[0];
    expect(action.kind).toBe('replace_vehicle');
    expect(action.ok).toBe(true);
    expect(action.reason).toBe('condition');
    expect(action.vehicleId).toBe(oldVehicle.id);
    expect(action.routeId).toBe(line.route.id);
    expect(action.cost).toBeGreaterThan(0);
    expect(action.resale).toBeGreaterThan(0);
    expect(company.vehicles).toHaveLength(1);
    const replacement = company.vehicles[0];
    expect(action.replacementVehicleId).toBe(replacement.id);
    expect(replacement.id).not.toBe(oldVehicle.id);
    expect(replacement.name).toBe('Old Faithful');
    expect(replacement.typeId).toBe('small_truck');
    expect(replacement.routeId).toBe(line.route.id);
    expect(replacement.tile).toEqual({ x: 3, y: 10 });
    expect(replacement.units[0].condition).toBe(1);
    expect(replacement.units[0].ageTicks).toBe(0);
    expect(replacement.alert).toBeNull();
    expect(company.cash).toBe(cashBefore - (action.cost ?? 0) + (action.resale ?? 0));
    expect(company.ledger.map((entry) => entry.category)).toEqual([
      'vehicle_purchase',
      'vehicle_purchase',
      'vehicle_sale',
    ]);
    expect(ledgerRefs(company, 'vehicle_sale')).toEqual([oldVehicle.id]);
    expect(ledgerRefs(company, 'vehicle_purchase')).toEqual([
      oldVehicle.id,
      replacement.id,
    ]);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('replacement sells first when cash alone cannot cover the new vehicle', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 3_000 });
    const line = addLine(company, 'Grain Line', 'truck', 1);
    expect(line.ok).toBe(true);
    if (!line.ok) return;
    const bought = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      routeId: line.route.id,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    const oldVehicle = bought.vehicle;
    oldVehicle.units[0].condition = 0.9;
    company.cash = 1_000;
    const cashBefore = company.cash;

    const report = replaceWornRivalVehicles(company, { replaceCondition: 0.95 });

    expect(report.replaced).toBe(1);
    const action = report.actions[0];
    expect(action.ok).toBe(true);
    expect(action.reason).toBe('condition');
    expect(company.vehicles).toHaveLength(1);
    expect(company.vehicles[0].id).not.toBe(oldVehicle.id);
    expect(company.vehicles[0].routeId).toBe(line.route.id);
    expect(action.resale).toBeGreaterThanOrEqual((action.cost ?? 0) - cashBefore);
    expect(company.cash).toBe(cashBefore + (action.resale ?? 0) - (action.cost ?? 0));
    expect(ledgerRefs(company, 'vehicle_sale')).toEqual([oldVehicle.id]);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('replacement keeps rail wagons and replaces a worn train as one vehicle', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Rail', startingCash: 60_000 });
    const line = addLine(company, 'Rail Line', 'train', 1);
    expect(line.ok).toBe(true);
    if (!line.ok) return;
    const bought = buyRivalVehicle(company, {
      transport: 'train',
      typeId: 'freight_hauler',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
      routeId: line.route.id,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    const oldTrain = bought.vehicle;
    expect(oldTrain.units.map((unit) => unit.typeId)).toEqual([
      'freight_hauler',
      'open_wagon',
      'van_wagon',
    ]);
    oldTrain.units[2].ageTicks = SETTINGS.ticksPerDay * 3_000;

    const report = replaceWornRivalVehicles(company);

    expect(report.replaced).toBe(1);
    expect(report.actions[0].reason).toBe('age');
    expect(company.vehicles).toHaveLength(1);
    const replacement = company.vehicles[0];
    expect(replacement.id).not.toBe(oldTrain.id);
    expect(replacement.transport).toBe('train');
    expect(replacement.routeId).toBe(line.route.id);
    expect(replacement.units.map((unit) => unit.typeId)).toEqual([
      'freight_hauler',
      'open_wagon',
      'van_wagon',
    ]);
    expect(replacement.units.every((unit) => unit.condition === 1 && unit.ageTicks === 0)).toBe(true);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('loss response sells the losing truck, keeps the profitable one and uses the sale action', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 20_000 });
    const lineA = addLine(company, 'Line A', 'truck', 1);
    const lineB = addLine(company, 'Line B', 'truck', 3);
    expect(lineA.ok).toBe(true);
    expect(lineB.ok).toBe(true);
    if (!lineA.ok || !lineB.ok) return;
    const buyA = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      routeId: lineA.route.id,
    });
    const buyB = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      routeId: lineB.route.id,
    });
    expect(buyA.ok).toBe(true);
    expect(buyB.ok).toBe(true);
    if (!buyA.ok || !buyB.ok) return;
    const truckA = buyA.vehicle;
    const truckB = buyB.vehicle;

    for (let day = 0; day < 5; day++) {
      expect(advanceRivalDay(company).ok).toBe(true);
    }
    const delivery = recordRivalDelivery(company, {
      vehicleId: truckA.id,
      cargoId: 'grain',
      amount: 4,
      distanceTiles: 20,
      tripTicks: 60,
    });
    expect(delivery.ok).toBe(true);
    if (delivery.ok) expect(delivery.payment).toBeGreaterThan(10);
    expect(rivalVehicleProfit(truckA)).toBeGreaterThan(0);
    expect(rivalVehicleProfit(truckB)).toBeLessThan(0);

    const cashBefore = company.cash;
    const soldRunningCost = truckB.runningCostTotal;
    const report = respondToRivalLosses(company);

    expect(report.sold).toBe(1);
    expect(report.actions).toHaveLength(1);
    const action = report.actions[0];
    expect(action.kind).toBe('sell_vehicle');
    expect(action.ok).toBe(true);
    expect(action.reason).toBe('loss');
    expect(action.vehicleId).toBe(truckB.id);
    expect(action.routeId).toBe(lineB.route.id);
    expect(company.vehicles.map((vehicle) => vehicle.id)).toEqual([truckA.id]);
    expect(company.cash).toBe(cashBefore + (action.resale ?? 0));
    expect(ledgerRefs(company, 'vehicle_sale')).toEqual([truckB.id]);
    const saleEntry = company.ledger.find((entry) => entry.category === 'vehicle_sale');
    expect(saleEntry?.amount).toBe(action.resale);
    expect(soldRunningCost).toBeGreaterThan(0);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('stuck recovery reassigns to another route, replaces on its own route, then sells with no slot', () => {
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: 40_000 });
    const lineA = addLine(company, 'Line A', 'truck', 1);
    const lineB = addLine(company, 'Line B', 'truck', 3);
    expect(lineA.ok).toBe(true);
    expect(lineB.ok).toBe(true);
    if (!lineA.ok || !lineB.ok) return;
    const stuckOnA = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      routeId: lineA.route.id,
    });
    const workerOnB = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      routeId: lineB.route.id,
    });
    expect(stuckOnA.ok).toBe(true);
    expect(workerOnB.ok).toBe(true);
    if (!stuckOnA.ok || !workerOnB.ok) return;
    stuckOnA.vehicle.alert = 'All orders are invalid. Remove them or add a new stop.';

    const reassign = recoverStuckRivalVehicles(company, { maxVehiclesPerRoute: 2 });

    expect(reassign.recovered).toBe(1);
    expect(reassign.assigned).toBe(1);
    expect(reassign.replaced).toBe(0);
    expect(reassign.actions).toHaveLength(1);
    expect(reassign.actions[0].kind).toBe('recover_vehicle');
    expect(reassign.actions[0].ok).toBe(true);
    expect(reassign.actions[0].reason).toContain('Reassigned');
    expect(reassign.actions[0].vehicleId).toBe(stuckOnA.vehicle.id);
    expect(stuckOnA.vehicle.routeId).toBe(lineB.route.id);
    expect(stuckOnA.vehicle.alert).toBeNull();
    expect(stuckOnA.vehicle.currentOrder).toBe(0);
    expect(company.vehicles).toHaveLength(2);

    const lonely = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
      name: 'Lonely Truck',
      routeId: lineA.route.id,
    });
    expect(lonely.ok).toBe(true);
    if (!lonely.ok) return;
    lonely.vehicle.alert = 'No road path to the next stop.';

    const replace = recoverStuckRivalVehicles(company, { maxVehiclesPerRoute: 2 });

    expect(replace.recovered).toBe(1);
    expect(replace.replaced).toBe(1);
    expect(replace.assigned).toBe(0);
    expect(replace.actions[0].kind).toBe('recover_vehicle');
    expect(replace.actions[0].reason).toContain('Replaced');
    expect(lonely.vehicle).toBeDefined();
    const replacedId = replace.actions[0].replacementVehicleId as number;
    const replacement = company.vehicles.find((vehicle) => vehicle.id === replacedId);
    expect(replacement).toBeDefined();
    expect(replacement?.name).toBe('Lonely Truck');
    expect(replacement?.routeId).toBe(lineA.route.id);
    expect(replacement?.alert).toBeNull();
    expect(company.vehicles.some((vehicle) => vehicle.id === lonely.vehicle.id)).toBe(false);

    const unassigned = buyRivalVehicle(company, {
      transport: 'truck',
      typeId: 'small_truck',
    });
    expect(unassigned.ok).toBe(true);
    if (!unassigned.ok) return;
    const beforeSale = company.cash;
    const sell = recoverStuckRivalVehicles(company, {
      maxVehiclesPerRoute: 1,
      stuckVehicleIds: [unassigned.vehicle.id],
    });

    expect(sell.recovered).toBe(1);
    expect(sell.sold).toBe(1);
    expect(sell.actions[0].kind).toBe('sell_vehicle');
    expect(sell.actions[0].reason).toBe('recovery');
    expect(sell.actions[0].vehicleId).toBe(unassigned.vehicle.id);
    expect(company.vehicles.some((vehicle) => vehicle.id === unassigned.vehicle.id)).toBe(false);
    expect(company.cash).toBe(beforeSale + (sell.actions[0].resale ?? 0));
    expect(ledgerRefs(company, 'vehicle_sale')).toContain(unassigned.vehicle.id);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('all four transport kinds buy, assign, replace and sell with the same actions', () => {
    const registry = ALL_TRANSPORT_REGISTRY;
    const company = createRivalCompany({ id: 1, name: 'Rival Group', startingCash: 500_000 });
    const specs: Array<{
      transport: 'truck' | 'train' | 'boat' | 'plane';
      typeId: string;
      wagonTypeIds?: string[];
      typeIds: string[];
    }> = [
      { transport: 'truck', typeId: 'small_truck', typeIds: ['small_truck'] },
      {
        transport: 'train',
        typeId: 'freight_hauler',
        wagonTypeIds: ['open_wagon'],
        typeIds: ['freight_hauler', 'open_wagon'],
      },
      { transport: 'boat', typeId: 'river_barge', typeIds: ['river_barge'] },
      { transport: 'plane', typeId: 'sky_hopper', typeIds: ['sky_hopper'] },
    ];
    const routes = new Map<string, number>();
    const vehicleIds = new Map<string, number>();
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      const line = addLine(company, `${spec.transport} line`, spec.transport, 1 + i * 2);
      expect(line.ok).toBe(true);
      if (!line.ok) return;
      routes.set(spec.transport, line.route.id);
      const bought = buyRivalVehicle(
        company,
        {
          transport: spec.transport,
          typeId: spec.typeId,
          wagonTypeIds: spec.wagonTypeIds,
          tile: { x: 2, y: 5 },
        },
        { registry },
      );
      expect(bought.ok).toBe(true);
      if (!bought.ok) return;
      expect(bought.vehicle.transport).toBe(spec.transport);
      expect(bought.vehicle.routeId).toBeNull();
      const assigned = assignRivalVehicle(company, bought.vehicle.id, line.route.id);
      expect(assigned.ok).toBe(true);
      expect(bought.vehicle.routeId).toBe(line.route.id);
      expect(bought.vehicle.units.map((unit) => unit.typeId)).toEqual(spec.typeIds);
      vehicleIds.set(spec.transport, bought.vehicle.id);
    }
    expect(company.vehicles).toHaveLength(4);
    expect(validateRivalCompany(company)).toEqual([]);

    for (const vehicle of company.vehicles) {
      for (const unit of vehicle.units) unit.condition = 0.1;
    }
    const beforeReplace = company.cash;
    const replaced = replaceWornRivalVehicles(company, { registry });

    expect(replaced.replaced).toBe(4);
    expect(replaced.actions).toHaveLength(4);
    expect(replaced.actions.every((action) => action.kind === 'replace_vehicle' && action.ok)).toBe(true);
    expect(company.vehicles).toHaveLength(4);
    let replacementCost = 0;
    let replacementResale = 0;
    for (const spec of specs) {
      const oldId = vehicleIds.get(spec.transport) as number;
      expect(company.vehicles.some((vehicle) => vehicle.id === oldId)).toBe(false);
      const fresh = company.vehicles.find((vehicle) => vehicle.transport === spec.transport);
      expect(fresh).toBeDefined();
      expect(fresh?.routeId).toBe(routes.get(spec.transport) as number);
      expect(fresh?.units.map((unit) => unit.typeId)).toEqual(spec.typeIds);
      expect(fresh?.units.every((unit) => unit.condition === 1)).toBe(true);
      const action = replaced.actions.find((item) => item.vehicleId === oldId);
      expect(action?.replacementVehicleId).toBe(fresh?.id as number);
      replacementCost += action?.cost ?? 0;
      replacementResale += action?.resale ?? 0;
    }
    expect(company.cash).toBe(beforeReplace - replacementCost + replacementResale);
    expect(validateRivalCompany(company)).toEqual([]);

    for (let day = 0; day < 5; day++) {
      expect(advanceRivalDay(company, { registry }).ok).toBe(true);
    }
    const beforeLoss = company.cash;
    const losses = respondToRivalLosses(company, { registry });

    expect(losses.sold).toBe(4);
    expect(losses.actions).toHaveLength(4);
    expect(losses.actions.every((action) => action.kind === 'sell_vehicle' && action.ok)).toBe(true);
    expect(losses.actions.map((action) => action.transport).sort()).toEqual([
      'boat',
      'plane',
      'train',
      'truck',
    ]);
    expect(company.vehicles).toHaveLength(0);
    const resaleTotal = losses.actions.reduce((sum, action) => sum + (action.resale ?? 0), 0);
    expect(company.cash).toBe(beforeLoss + resaleTotal);
    expect(company.ledger.filter((entry) => entry.category === 'vehicle_purchase')).toHaveLength(8);
    expect(company.ledger.filter((entry) => entry.category === 'vehicle_sale')).toHaveLength(8);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('manageRivalFleet grows, recovers, replaces and sells in one loop', () => {
    const state = makeTruckWorld();
    const company = createRivalCompany({ id: 1, name: 'Rival Freight', startingCash: MONEY });

    const first = manageRivalFleet(state, company, { modes: ['truck'] });
    expect(first.routesAdded).toBe(1);
    expect(first.bought).toBe(1);
    expect(actionsOf(first)).toEqual([
      ['add_route', true],
      ['buy_vehicle', true],
    ]);
    expect(company.vehicles).toHaveLength(1);
    const grownId = company.vehicles[0].id;
    expect(validateRivalCompany(company)).toEqual([]);

    company.vehicles[0].alert = 'No road path to the next stop.';
    const second = manageRivalFleet(state, company, { modes: ['truck'], maxRoutes: 1 });
    expect(second.recovered).toBe(1);
    expect(second.replaced).toBe(1);
    expect(second.routesAdded).toBe(0);
    expect(company.vehicles).toHaveLength(1);
    expect(company.vehicles[0].id).not.toBe(grownId);
    expect(company.vehicles[0].alert).toBeNull();
    expect(company.routes).toHaveLength(1);
    const recoveredId = company.vehicles[0].id;
    expect(validateRivalCompany(company)).toEqual([]);

    for (let day = 0; day < 5; day++) {
      expect(advanceRivalDay(company).ok).toBe(true);
    }
    const third = manageRivalFleet(state, company, { modes: ['truck'], maxRoutes: 1 });
    expect(third.sold).toBe(1);
    expect(third.routesAdded).toBe(0);
    expect(third.actions.some((action) => action.kind === 'sell_vehicle' && action.reason === 'loss')).toBe(true);
    expect(company.vehicles).toHaveLength(0);
    expect(company.vehicles.some((vehicle) => vehicle.id === recoveredId)).toBe(false);
    expect(company.routes).toHaveLength(1);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('stop ID helper is deterministic and the module stays plain TypeScript without unseeded random', () => {
    expect(defaultRivalStopId({ tile: { x: 4, y: 7 } })).toBe(defaultRivalStopId({ tile: { x: 4, y: 7 } }));
    expect(defaultRivalStopId({ tile: { x: 4, y: 7 } })).toBeGreaterThan(0);
    expect(defaultRivalStopId({ tile: { x: 4, y: 7 } })).not.toBe(
      defaultRivalStopId({ tile: { x: 7, y: 4 } }),
    );
    const source = readFileSync(new URL('../../src/sim/rivals/fleet.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('three');
    expect(source).not.toContain('Math.random');
    expect(source).not.toContain('Date.now');
  });
});
