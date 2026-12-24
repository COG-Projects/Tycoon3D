import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import { calculatePayment, type PaymentVehicle } from '../../../src/sim/cargo/payments';
import { addVehicle } from '../../../src/sim/fleet/state';
import {
  createTransferWorld,
  serveHubStop,
  type TransferVehicle,
  type TransferWorld,
} from '../../../src/sim/fleet/transfer';
import type { CargoLot, Stop, TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { Simulation } from '../../../src/sim/simulation';
import type { StationState, TileCoord } from '../../../src/sim/types';

// FLT-061: live stop service enforces stop acceptance, cargo classes, per-unit capacity and
// pays only for the units a stop actually accepts.

const SEED = 31337;

function paymentTruck(): PaymentVehicle {
  const truck = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
  if (!truck) throw new Error('small_truck is missing.');
  return { transport: 'truck', unitTypes: [truck] };
}

function makeStop(id: number, x: number, y: number): Stop {
  const tile = { x, y };
  return {
    id,
    kind: 'truck_stop',
    name: `Stop ${id}`,
    tile,
    orientation: 0,
    tiles: [tile],
    bays: 1,
    industryId: null,
  };
}

function makeLot(
  id: number,
  cargoId: string,
  amount: number,
  ageTicks: number,
  sourceId: number | null,
  stopId: number | null,
  ownerCompanyId: number | null,
): CargoLot {
  return { id, cargoId, amount, ageTicks, sourceId, stopId, ownerCompanyId };
}

function carryingTruck(): TransferVehicle {
  return {
    lots: [makeLot(50, 'grain', 5, 0, 42, null, 1)],
    capacity: 10,
    accepts: null,
  };
}

function emptyWorld(): TransferWorld {
  return createTransferWorld(1, [], {}, 100);
}

describe('FLT-061 transfer stop acceptance and cargo holds', () => {
  test('a stop that accepts nothing keeps carried cargo on the vehicle and pays nothing', () => {
    const result = serveHubStop(emptyWorld(), carryingTruck(), {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      leg: { distanceTiles: 10, tripTicks: 40 },
      acceptFromVehicle: [],
      paymentVehicle: paymentTruck(),
    });
    expect(result.ok).toBe(true);
    expect(result.sold).toEqual([]);
    expect(result.payment).toBe(0);
    expect(result.payments).toEqual([]);
    expect(result.paymentLotIds).toEqual([]);
    expect(result.vehicle.lots).toHaveLength(1);
    expect(result.vehicle.lots[0]).toMatchObject({ id: 50, cargoId: 'grain', amount: 5 });
    expect(result.world.trips[50]?.legs).toHaveLength(1);
  });

  test('load and full orders do not sell carried cargo; an unload order sells accepted cargo once', () => {
    const paymentVehicle = paymentTruck();
    for (const rule of ['load', 'full'] as const) {
      const result = serveHubStop(emptyWorld(), carryingTruck(), {
        order: { load: rule, waitTicks: 0, cargoId: null },
        stopId: 1,
        hubs: [],
        leg: { distanceTiles: 10, tripTicks: 40 },
        acceptFromVehicle: ['grain'],
        paymentVehicle,
      });
      expect(result.ok).toBe(true);
      expect(result.sold).toEqual([]);
      expect(result.payment).toBe(0);
      expect(result.payments).toEqual([]);
      expect(result.paymentLotIds).toEqual([]);
      expect(result.vehicle.lots).toHaveLength(1);
      expect(result.vehicle.lots[0]?.amount).toBe(5);
    }

    const legacy = serveHubStop(emptyWorld(), carryingTruck(), {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      leg: { distanceTiles: 10, tripTicks: 40 },
      acceptFromVehicle: ['grain'],
      paymentVehicle,
    });
    expect(legacy.ok).toBe(true);
    expect(legacy.sold).toEqual([{ cargoId: 'grain', amount: 5 }]);
    expect(legacy.payment).toBeGreaterThan(0);
    expect(legacy.payments).toHaveLength(1);
    expect(legacy.paymentLotIds).toEqual([50]);
    expect(legacy.vehicle.lots).toEqual([]);
    expect(legacy.world.trips[50]).toBeUndefined();
  });

  test('acceptUnits sells and pays only for the accepted units and keeps the rest', () => {
    const paymentVehicle = paymentTruck();
    const legIn = { distanceTiles: 12, tripTicks: 50 };
    const partial = serveHubStop(emptyWorld(), carryingTruck(), {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      leg: legIn,
      acceptFromVehicle: ['grain'],
      acceptUnits: { grain: 3 },
      paymentVehicle,
    });
    expect(partial.ok).toBe(true);
    expect(partial.sold).toEqual([{ cargoId: 'grain', amount: 3 }]);
    expect(partial.payments).toHaveLength(1);
    expect(partial.payments[0].amount).toBe(3);
    expect(partial.paymentLotIds).toEqual([50]);
    const expected = calculatePayment({
      cargoId: 'grain',
      amount: 3,
      distanceTiles: legIn.distanceTiles,
      tripTicks: legIn.tripTicks,
      vehicle: paymentVehicle,
      ageTicks: 0,
    });
    expect(partial.payment).toBe(expected.payment);
    expect(partial.vehicle.lots).toHaveLength(1);
    expect(partial.vehicle.lots[0]).toMatchObject({ id: 50, cargoId: 'grain', amount: 2 });
    // The unsold remainder keeps its trip history so the later sale prices the whole trip.
    expect(partial.world.trips[50]?.legs).toEqual([legIn]);

    const rest = serveHubStop(partial.world, partial.vehicle, {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      leg: { distanceTiles: 8, tripTicks: 20 },
      acceptFromVehicle: ['grain'],
      acceptUnits: { grain: 0 },
      paymentVehicle,
    });
    expect(rest.ok).toBe(true);
    expect(rest.sold).toEqual([]);
    expect(rest.payment).toBe(0);
    expect(rest.vehicle.lots[0]?.amount).toBe(2);

    const remainder = serveHubStop(partial.world, partial.vehicle, {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      leg: { distanceTiles: 8, tripTicks: 20 },
      acceptFromVehicle: ['grain'],
      paymentVehicle,
    });
    expect(remainder.ok).toBe(true);
    expect(remainder.sold).toEqual([{ cargoId: 'grain', amount: 2 }]);
    const expectedRest = calculatePayment({
      cargoId: 'grain',
      amount: 2,
      distanceTiles: 20,
      tripTicks: 70,
      vehicle: paymentVehicle,
      ageTicks: 0,
    });
    expect(remainder.payment).toBe(expectedRest.payment);
    expect(remainder.vehicle.lots).toEqual([]);
  });

  test('per-unit holds cap loading at each unit capacity and cargo classes', () => {
    const paymentVehicle = paymentTruck();
    const world = emptyWorld();

    // Two bulk holds: loading fills hold 1 (10) then hold 2 (4), never past the 14 total.
    const twoHolds: TransferVehicle = {
      lots: [],
      capacity: 14,
      accepts: ['grain'],
      holds: [
        { capacity: 10, accepts: ['grain'] },
        { capacity: 4, accepts: ['grain'] },
      ],
    };
    const filled = serveHubStop(world, twoHolds, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      localSupply: [makeLot(1, 'grain', 20, 0, 42, 1, null)],
      paymentVehicle,
    });
    expect(filled.ok).toBe(true);
    expect(filled.loaded).toEqual([{ cargoId: 'grain', amount: 14 }]);
    expect(filled.vehicle.lots.reduce((sum, lot) => sum + lot.amount, 0)).toBe(14);

    // A grain hold and a fuel hold: grain only fills the grain hold, fuel only the fuel hold.
    const mixedHolds: TransferVehicle = {
      lots: [],
      capacity: 11,
      accepts: ['grain', 'fuel'],
      holds: [
        { capacity: 5, accepts: ['grain'] },
        { capacity: 6, accepts: ['fuel'] },
      ],
    };
    const classLimited = serveHubStop(world, mixedHolds, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      localSupply: [makeLot(2, 'grain', 8, 0, 42, 1, null)],
      paymentVehicle,
    });
    expect(classLimited.ok).toBe(true);
    expect(classLimited.loaded).toEqual([{ cargoId: 'grain', amount: 5 }]);

    const fuelOnly = serveHubStop(world, mixedHolds, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      localSupply: [makeLot(3, 'fuel', 4, 0, 43, 1, null)],
      paymentVehicle,
    });
    expect(fuelOnly.ok).toBe(true);
    expect(fuelOnly.loaded).toEqual([{ cargoId: 'fuel', amount: 4 }]);

    const wrongClass: TransferVehicle = {
      lots: [],
      capacity: 5,
      accepts: ['fuel'],
      holds: [{ capacity: 5, accepts: ['fuel'] }],
    };
    const rejected = serveHubStop(world, wrongClass, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      localSupply: [makeLot(4, 'grain', 6, 0, 44, 1, null)],
      paymentVehicle,
    });
    expect(rejected.ok).toBe(true);
    expect(rejected.loaded).toEqual([]);
    expect(rejected.vehicle.lots).toEqual([]);

    // A full order waits only while compatible cargo can still fit into a hold.
    const partial: TransferVehicle = {
      lots: [makeLot(60, 'grain', 5, 0, 42, null, 1)],
      capacity: 10,
      accepts: ['grain'],
      holds: [{ capacity: 10, accepts: ['grain'] }],
    };
    const waits = serveHubStop(world, partial, {
      order: { load: 'full', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      refill: { grain: 5 },
      paymentVehicle,
    });
    expect(waits.ok).toBe(true);
    expect(waits.waitingForFullLoad).toBe(true);
    const wrongRefill = serveHubStop(world, partial, {
      order: { load: 'full', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs: [],
      refill: { fuel: 5 },
      paymentVehicle,
    });
    expect(wrongRefill.ok).toBe(true);
    expect(wrongRefill.waitingForFullLoad).toBe(false);

    const badHold = serveHubStop(
      world,
      { lots: [], holds: [{ capacity: -1 }] },
      { order: { load: 'load', waitTicks: 0, cargoId: null }, stopId: 1, hubs: [] },
    );
    expect(badHold.ok).toBe(false);
  });
});

// --- Live fleet service scenarios ---

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeRect(sim: Simulation, width: number, height: number): TileCoord {
  const size = sim.size;
  for (let y = 2; y <= size - height - 2; y++) {
    for (let x = 2; x <= size - width - 2; x++) {
      let ok = true;
      for (let dy = 0; dy < height && ok; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (!isFreeLand(sim, x + dx, y + dy)) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`No free ${width}x${height} rectangle found`);
}

function flattenRect(sim: Simulation, origin: TileCoord, width: number, height: number, value = 2): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      sim.state.heights[sim.index(origin.x + dx, origin.y + dy)] = value;
    }
  }
}

function addRoute(
  sim: Simulation,
  name: string,
  transport: TransportKind,
  inputs: Array<{ stopId: number; tile: TileCoord; load: 'load' | 'noLoad' | 'full' }>,
) {
  const id = sim.state.nextId++;
  const orders = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: input.load,
    status: 'active' as const,
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addTruck(
  sim: Simulation,
  options: {
    typeId: string;
    tile: TileCoord;
    routeId: number;
    cargo?: { typeId: string; amount: number };
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: `Test Truck ${sim.state.nextId}`,
      transport: 'truck',
      typeId: options.typeId,
      tile: { x: options.tile.x, y: options.tile.y },
      routeId: options.routeId,
      currentOrder: 0,
      status: 'idle',
      units: options.cargo ? [{ typeId: options.typeId, cargo: options.cargo }] : undefined,
    },
    () => sim.state.nextId++,
  );
}

interface LineFixture {
  sim: Simulation;
  source: StationState;
  sink: StationState;
  start: TileCoord;
  sinkEntry: TileCoord;
}

// A farm stop (grain producer) linked to one station and a second station at the end of a
// straight 5-tile road. With buyer true the second station is linked to a mill (grain buyer).
function buildLine(options: { buyer: boolean; farmStock?: number }): LineFixture {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 500_000;
  const base = findFreeRect(sim, 10, 6);
  flattenRect(sim, base, 10, 6, 2);
  const bx = base.x;
  const by = base.y;
  for (let x = bx + 1; x <= bx + 6; x++) {
    expect(sim.buildRoad(x, by + 1).ok).toBe(true);
  }
  expect(sim.buildStation(bx + 1, by + 2, 0).ok).toBe(true);
  expect(sim.buildStation(bx + 6, by + 2, 0).ok).toBe(true);
  const source = sim.stationAt(bx + 1, by + 2);
  const sink = sim.stationAt(bx + 6, by + 2);
  if (!source || !sink) throw new Error('Test stations were not built');
  const farm = sim.state.industries.find((industry) => industry.typeId === 'farm');
  const mill = options.buyer ? sim.state.industries.find((industry) => industry.typeId === 'mill') : null;
  if (!farm || (options.buyer && !mill)) throw new Error('Missing farm or mill industry');
  source.industryId = farm.id;
  sink.industryId = mill ? mill.id : null;
  const farmRuntime = sim.state.recipes?.['farm'];
  if (farmRuntime) farmRuntime.stock = { grain: options.farmStock ?? 10 };
  const millRuntime = sim.state.recipes?.['mill'];
  if (millRuntime) millRuntime.stock = {};
  return {
    sim,
    source,
    sink,
    start: { x: bx + 1, y: by + 1 },
    sinkEntry: { x: bx + 6, y: by + 1 },
  };
}

describe('FLT-061 live stop acceptance and cargo class limits', () => {
  test('a live vehicle cannot load cargo outside its type cargo classes', () => {
    // farm_tanker carries liquids only; farm grain is bulk, so nothing loads.
    const { sim, source, sink, start } = buildLine({ buyer: true, farmStock: 10 });
    const route = addRoute(sim, 'Wrong class line', 'truck', [
      { stopId: source.id, tile: source.tile, load: 'load' },
      { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
    ]);
    const truck = addTruck(sim, { typeId: 'farm_tanker', tile: start, routeId: route.id });
    const farmRuntime = sim.state.recipes?.['farm'];
    let sawCargo = false;
    let minFarmStock = farmRuntime?.stock.grain ?? 0;
    for (let i = 0; i < 200; i++) {
      sim.tick();
      if ((truck.units[0]?.cargo?.amount ?? 0) > 0) sawCargo = true;
      minFarmStock = Math.min(minFarmStock, farmRuntime?.stock.grain ?? 0);
    }
    expect(sawCargo).toBe(false);
    expect(minFarmStock).toBeGreaterThanOrEqual(10);
    expect(truck.incomeTotal).toBe(0);
    expect(truck.trips).toBe(0);
    expect(truck.alert ?? '').not.toContain('Stop service failed');
    expect(sim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === truck.id)).toBe(false);
  });

  test('a live truck loads at a producer but earns nothing at a stop with no buyer', () => {
    const { sim, source, sink, start } = buildLine({ buyer: false, farmStock: 10 });
    const route = addRoute(sim, 'No buyer line', 'truck', [
      { stopId: source.id, tile: source.tile, load: 'load' },
      { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
    ]);
    const truck = addTruck(sim, { typeId: 'mini_tipper', tile: start, routeId: route.id });
    let sawCargo = false;
    for (let i = 0; i < 300; i++) {
      sim.tick();
      if ((truck.units[0]?.cargo?.amount ?? 0) > 0) sawCargo = true;
    }
    expect(sawCargo).toBe(true);
    expect(truck.incomeTotal).toBe(0);
    expect(truck.trips).toBe(0);
    expect(sim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === truck.id)).toBe(false);
    // The grain never sells, so the truck still carries it after visiting the plain stop.
    expect(truck.units[0]?.cargo?.typeId).toBe('grain');
    expect(truck.units[0]?.cargo?.amount).toBeGreaterThan(0);
    expect(truck.alert ?? '').not.toContain('Stop service failed');
  });

  test('a live delivery at a buyer pays only for the accepted units and keeps the rest aboard', () => {
    // quarry_tipper carries 16 bulk units; the mill input cap is 10, so only 10 sell.
    const { sim, source, sink, start } = buildLine({ buyer: true, farmStock: 20 });
    const route = addRoute(sim, 'Buyer line', 'truck', [
      { stopId: source.id, tile: source.tile, load: 'load' },
      { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
    ]);
    const truck = addTruck(sim, { typeId: 'quarry_tipper', tile: start, routeId: route.id });
    let sawFullLoad = false;
    for (let i = 0; i < 400 && truck.incomeTotal === 0; i++) {
      sim.tick();
      if ((truck.units[0]?.cargo?.amount ?? 0) === 16) sawFullLoad = true;
    }
    expect(sawFullLoad).toBe(true);
    expect(truck.incomeTotal).toBeGreaterThan(0);
    expect(truck.trips).toBe(1);
    // 6 units over the mill input cap stay on the truck and earn nothing.
    expect(truck.units[0]?.cargo).toEqual({ typeId: 'grain', amount: 6 });
    const deliveries = sim.state.ledger.filter(
      (entry) => entry.category === 'delivery' && entry.refId === truck.id,
    );
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].amount).toBe(truck.incomeTotal);
    expect(sim.state.recipes?.['mill']?.stock.grain).toBeGreaterThan(0);
    expect(truck.alert ?? '').not.toContain('Stop service failed');
  });

  test('a live load order at a buyer does not sell carried cargo', () => {
    // The truck starts carrying 5 grain and drives to the mill under a load order. The mill
    // buys grain, but load does not sell: no income, no trip, cargo stays aboard.
    const { sim, sink, start } = buildLine({ buyer: true });
    const route = addRoute(sim, 'Load only line', 'truck', [
      { stopId: sink.id, tile: sink.tile, load: 'load' },
    ]);
    const truck = addTruck(sim, {
      typeId: 'mini_tipper',
      tile: start,
      routeId: route.id,
      cargo: { typeId: 'grain', amount: 5 },
    });
    let arrived = false;
    for (let i = 0; i < 200; i++) {
      sim.tick();
      if (truck.status === 'dwelling' && truck.currentOrder === 0) arrived = true;
    }
    expect(arrived).toBe(true);
    expect(truck.incomeTotal).toBe(0);
    expect(truck.trips).toBe(0);
    expect(sim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === truck.id)).toBe(false);
    expect(truck.units[0]?.cargo).toEqual({ typeId: 'grain', amount: 5 });
    expect(sim.state.recipes?.['mill']?.stock.grain ?? 0).toBe(0);
  });

  test('a unit type change refreshes transfer holds and cargo class limits', () => {
    // The truck starts as a farm_tanker (liquid only, capacity 8), so its first stop service
    // creates transfer holds that reject grain. After the unit changes to a quarry_tipper
    // (bulk, capacity 16), the same runtime vehicle refreshes its holds and loads 16 grain.
    const { sim, source, sink, start } = buildLine({ buyer: true, farmStock: 20 });
    const route = addRoute(sim, 'Refit line', 'truck', [
      { stopId: source.id, tile: source.tile, load: 'load' },
      { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
    ]);
    const truck = addTruck(sim, { typeId: 'farm_tanker', tile: start, routeId: route.id });
    let served = false;
    for (let i = 0; i < 200 && !served; i++) {
      sim.tick();
      if (truck.status === 'dwelling') served = true;
    }
    expect(served).toBe(true);
    expect(truck.units[0]?.cargo ?? null).toBeNull();

    truck.units[0]!.typeId = 'quarry_tipper';
    truck.typeId = 'quarry_tipper';
    let loaded = 0;
    for (let i = 0; i < 800 && loaded < 16; i++) {
      sim.tick();
      loaded = Math.max(loaded, truck.units[0]?.cargo?.amount ?? 0);
    }
    expect(loaded).toBe(16);
    expect(truck.units[0]?.cargo).toEqual({ typeId: 'grain', amount: 16 });
    expect(truck.alert ?? '').not.toContain('Stop service failed');
  });
});
