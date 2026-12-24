import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../../src/data/industries';
import { SETTINGS } from '../../../src/data/settings';
import { getTruckType } from '../../../src/data/truckTypes';
import { runtimeRoom } from '../../../src/sim/cargo/runtime';
import { unitCanCarryCargo } from '../../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../../src/sim/fleet/state';
import { startRefit } from '../../../src/sim/fleet/refit';
import { BREAKDOWN_ALERT, getReliabilityRoll } from '../../../src/sim/fleet/service';
import { DEFAULT_MOVEMENT_HANDLERS } from '../../../src/sim/fleet/stateMachine';
import type { TransportKind, VehicleState, VehicleUnitInput } from '../../../src/sim/fleet/types';
import { buildRailLine } from '../../../src/sim/rail/graph';
import { buildRailStation } from '../../../src/sim/rail/stations';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../../src/sim/roads/maintenance';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { GameState, StationState, TileCoord } from '../../../src/sim/types';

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

interface OrderInput {
  stopId: number;
  tile: TileCoord;
  load: RouteOrder['load'];
}

function addRoute(sim: Simulation, name: string, transport: TransportKind, inputs: OrderInput[]): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: input.load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addFleetVehicle(
  sim: Simulation,
  input: {
    name: string;
    transport: TransportKind;
    typeId: string;
    tile: TileCoord;
    routeId?: number | null;
    units?: VehicleUnitInput[];
    status?: 'idle' | 'driving' | 'dwelling' | 'waitingForRoute' | 'queued' | 'servicing' | 'sold' | 'paused';
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: input.transport,
      typeId: input.typeId,
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId ?? null,
      currentOrder: -1,
      status: input.status ?? 'idle',
      units: input.units,
    },
    () => sim.state.nextId++,
  );
}

function manhattan(a: TileCoord, b: TileCoord): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function linePath(a: TileCoord, b: TileCoord): TileCoord[] {
  const tiles: TileCoord[] = [{ x: a.x, y: a.y }];
  let x = a.x;
  let y = a.y;
  while (x !== b.x) {
    x += Math.sign(b.x - x);
    tiles.push({ x, y });
  }
  while (y !== b.y) {
    y += Math.sign(b.y - y);
    tiles.push({ x, y });
  }
  return tiles;
}

function columnThenRowPath(a: TileCoord, b: TileCoord): TileCoord[] {
  const tiles: TileCoord[] = [{ x: a.x, y: a.y }];
  let x = a.x;
  let y = a.y;
  while (y !== b.y) {
    y += Math.sign(b.y - y);
    tiles.push({ x, y });
  }
  while (x !== b.x) {
    x += Math.sign(b.x - x);
    tiles.push({ x, y });
  }
  return tiles;
}

interface StopSpot {
  stationTile: TileCoord;
  entryTile: TileCoord;
  cargoId?: string;
}

function smallTruckFits(cargoId: string): boolean {
  const truck = LIVE_VEHICLE_REGISTRY.byId.get('small_truck');
  return !!truck && unitCanCarryCargo(truck, cargoId);
}

function findBuyerFor(sim: Simulation, cargoId: string) {
  return (
    sim.state.industries.find((industry) => runtimeRoom(sim.state, industry.typeId, cargoId) > 0) ??
    null
  );
}

// Find two free stop spots with a clear road path between their entry tiles. The first stop is
// next to a producer industry whose output fits the test truck, and the second stop is linked
// to a buyer industry that accepts that output.
function findRoutePair(sim: Simulation): {
  source: StationState;
  sink: StationState;
  entryRoads: TileCoord[];
} {
  const size = sim.size;
  const sourceSpots: StopSpot[] = [];
  const sinkSpots: StopSpot[] = [];
  for (let y = 1; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      const spot: StopSpot = { stationTile: { x, y }, entryTile: { x, y: y - 1 } };
      if (industry) {
        const type = getIndustryType(industry.typeId);
        if (
          type.kind === 'producer' &&
          type.outputCargoId &&
          smallTruckFits(type.outputCargoId) &&
          findBuyerFor(sim, type.outputCargoId)
        ) {
          sourceSpots.push({ ...spot, cargoId: type.outputCargoId });
        }
        continue;
      }
      sinkSpots.push(spot);
    }
  }
  for (const source of sourceSpots) {
    const cargoId = source.cargoId;
    if (!cargoId) continue;
    const buyer = findBuyerFor(sim, cargoId);
    if (!buyer) continue;
    for (const sink of sinkSpots) {
      if (manhattan(source.entryTile, sink.entryTile) > 30) continue;
      for (const path of [linePath(source.entryTile, sink.entryTile), columnThenRowPath(source.entryTile, sink.entryTile)]) {
        if (path.length < 3) continue;
        const blocked = path.some(
          (tile) =>
            !isFreeLand(sim, tile.x, tile.y) ||
            (tile.x === source.stationTile.x && tile.y === source.stationTile.y) ||
            (tile.x === sink.stationTile.x && tile.y === sink.stationTile.y),
        );
        if (blocked) continue;
        const sourceBuilt = sim.buildStation(source.stationTile.x, source.stationTile.y, 0);
        const sinkBuilt = sim.buildStation(sink.stationTile.x, sink.stationTile.y, 0);
        if (!sourceBuilt.ok || !sinkBuilt.ok) continue;
        let roadsOk = true;
        for (const tile of path) {
          if (!sim.buildRoad(tile.x, tile.y).ok) {
            roadsOk = false;
            break;
          }
        }
        if (!roadsOk) continue;
        const sourceStation = sim.stationAt(source.stationTile.x, source.stationTile.y);
        const sinkStation = sim.stationAt(sink.stationTile.x, sink.stationTile.y);
        if (!sourceStation || !sinkStation || sourceStation.industryId === null) continue;
        sinkStation.industryId = buyer.id;
        return { source: sourceStation, sink: sinkStation, entryRoads: path };
      }
    }
  }
  throw new Error('No connected source and sink stop pair found');
}

describe('FLT-025 live fleet tick', () => {
  test('default handlers cover truck, train, boat and plane', () => {
    for (const transport of ['truck', 'train', 'boat', 'plane'] as const) {
      const handler = DEFAULT_MOVEMENT_HANDLERS[transport];
      expect(handler).toBeDefined();
      expect(handler?.transport).toBe(transport);
    }
  });

  test('Simulation.tick moves a routed truck, serves stops, loads and unloads cargo and books delivery payment', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const pair = findRoutePair(sim);
    expect(pair.entryRoads.length).toBeGreaterThan(1);

    const route = addRoute(sim, 'Truck source to sink', 'truck', [
      { stopId: pair.source.id, tile: pair.source.tile, load: 'load' },
      { stopId: pair.sink.id, tile: pair.sink.tile, load: 'noLoad' },
    ]);
    const startTile = { x: pair.source.tile.x, y: pair.source.tile.y - 1 };
    const truck = addFleetVehicle(sim, {
      name: 'Fleet Hauler 1',
      transport: 'truck',
      typeId: 'small_truck',
      tile: startTile,
      routeId: route.id,
    });
    truck.currentOrder = 0;
    truck.status = 'idle';

    let delivered = false;
    let maxDistance = 0;
    let sawTruckCargo = false;
    let sourceWaitingSeen = 0;
    for (let i = 0; i < 900 && !delivered; i++) {
      const incomeBefore = truck.incomeTotal;
      sim.tick();
      maxDistance = Math.max(maxDistance, manhattan(truck.tile, startTile));
      sourceWaitingSeen = Math.max(sourceWaitingSeen, pair.source.waiting);
      if (truck.units[0].cargo && truck.units[0].cargo.amount > 0) sawTruckCargo = true;
      if (truck.incomeTotal > incomeBefore) delivered = true;
    }

    expect(delivered).toBe(true);
    expect(maxDistance).toBeGreaterThan(0);
    expect(sourceWaitingSeen).toBeGreaterThan(0);
    expect(sawTruckCargo).toBe(true);
    expect(truck.incomeTotal).toBeGreaterThan(0);
    expect(truck.trips).toBeGreaterThanOrEqual(1);
    // The delivered load left the truck empty.
    expect(truck.units[0].cargo).toBeNull();
    expect(truck.alert ?? '').not.toContain('No movement handler');
    expect(
      sim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === truck.id && entry.amount > 0),
    ).toBe(true);
  });

  test('Simulation.tick completes a paid refit at its ready tick', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 50_000;
    const rect = findFreeRect(sim, 3, 2);
    const depotTile = { x: rect.x + 1, y: rect.y };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    const vehicle = addFleetVehicle(sim, {
      name: 'Refit Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: depotTile,
    });
    const result = startRefit(sim.state, {
      vehicleId: vehicle.id,
      depotId: depot.id,
      targetTypeId: 'city_van',
    });
    expect(result.ok).toBe(true);
    expect(vehicle.status).toBe('servicing');
    expect(vehicle.typeId).toBe('small_truck');

    for (let i = 0; i < 9; i++) sim.tick();
    expect(vehicle.status).toBe('servicing');
    expect(vehicle.typeId).toBe('small_truck');

    sim.tick();
    expect(vehicle.status).toBe('idle');
    expect(vehicle.typeId).toBe('city_van');
    expect(vehicle.units[0].typeId).toBe('city_van');
    expect(sim.state.refits).toEqual([]);
  });

  test('Simulation.tick applies day-rollover running cost, wear and a reliability breakdown', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 50_000;
    const rect = findFreeRect(sim, 3, 3);
    const stationTile = { x: rect.x + 1, y: rect.y + 2 };
    const entryTile = { x: stationTile.x, y: stationTile.y - 1 };
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    expect(sim.buildRoad(entryTile.x, entryTile.y).ok).toBe(true);
    const station = sim.stationAt(stationTile.x, stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    const route = addRoute(sim, 'Wear line', 'truck', [
      { stopId: station.id, tile: station.tile, load: 'load' },
    ]);
    const vehicle = addFleetVehicle(sim, {
      name: 'Wear Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: rect.x, y: rect.y },
      routeId: route.id,
      units: [{ typeId: 'small_truck', condition: 0.2 }],
    });
    vehicle.currentOrder = 0;

    let targetDay = -1;
    for (let day = 1; day < 500; day++) {
      if (getReliabilityRoll(sim.state.seed, vehicle.id, day) < 0.05) {
        targetDay = day;
        break;
      }
    }
    expect(targetDay).toBeGreaterThan(0);
    sim.state.day = targetDay - 1;
    sim.state.tickInDay = SETTINGS.ticksPerDay - 1;
    sim.state.tickInDay = SETTINGS.ticksPerDay - 5;
    const moneyBefore = sim.state.money;
    const cost = getTruckType('small_truck').runningCostPerDay;
    const conditionBefore = vehicle.units[0].condition;

    for (let i = 0; i < 5; i++) sim.tick();

    expect(sim.state.day).toBe(targetDay);
    expect(vehicle.units[0].condition).toBeLessThan(conditionBefore);
    expect(vehicle.units[0].condition).toBeGreaterThanOrEqual(0.05);
    expect(vehicle.runningCostTotal).toBe(cost);
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBe(0.05);
    expect(sim.state.money).toBeCloseTo(moneyBefore - cost - upkeep, 6);
    const upkeepLines = sim.state.ledger.filter((entry) => entry.category === 'maintenance');
    expect(upkeepLines.length).toBe(1);
    expect(upkeepLines[0]).toMatchObject({ day: targetDay, category: 'maintenance', amount: -upkeep, refId: null });
    expect(vehicle.status).toBe('dwelling');
    expect(vehicle.alert).toBe(BREAKDOWN_ALERT);
    expect(vehicle.dwellTicks).toBeGreaterThan(0);
  });

  test('Simulation.tick transfers cargo at a rail-road hub and a train loads it and sells it', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const producer = sim.state.industries.find((ind) => {
      const type = getIndustryType(ind.typeId);
      return type.kind === 'producer' && !!type.outputCargoId;
    });
    expect(producer).toBeDefined();
    if (!producer) return;

    // Clean flat block: roads and source/hub truck stops on row by+2, rail line on row by+5.
    const base = findFreeRect(sim, 8, 7);
    flattenRect(sim, base, 8, 7, 2);
    const bx = base.x;
    const by = base.y;
    const trackFrom = { x: bx + 1, y: by + 5 };
    const trackTo = { x: bx + 6, y: by + 5 };
    expect(buildRailLine(sim.state, trackFrom, trackTo).ok).toBe(true);
    const railStationBuilt = buildRailStation(sim.state, {
      tile: { x: bx + 5, y: by + 4 },
      orientation: 2,
      bays: 1,
      name: 'Hub Rail',
    });
    expect(railStationBuilt.ok).toBe(true);
    const railStation = railStationBuilt.station;
    if (!railStation) return;

    for (let x = bx + 1; x <= bx + 4; x++) {
      expect(sim.buildRoad(x, by + 1).ok).toBe(true);
    }
    expect(sim.buildStation(bx + 1, by + 2, 0).ok).toBe(true);
    expect(sim.buildStation(bx + 4, by + 2, 0).ok).toBe(true);
    // A truck stop on the rail line with a real buyer accepts the train load after the hub.
    expect(sim.buildStation(bx + 2, by + 4, 2).ok).toBe(true);
    const source = sim.stationAt(bx + 1, by + 2);
    const hubTruck = sim.stationAt(bx + 4, by + 2);
    const buyerStop = sim.stationAt(bx + 2, by + 4);
    expect(source).not.toBeNull();
    expect(hubTruck).not.toBeNull();
    expect(buyerStop).not.toBeNull();
    if (!source || !hubTruck || !buyerStop) return;
    // Link the source stop to a producer so the live station fill puts cargo there.
    source.industryId = producer.id;
    const producerType = getIndustryType(producer.typeId);
    const cargoId = producerType.outputCargoId;
    if (!cargoId) throw new Error('Producer has no output cargo');
    const buyer = findBuyerFor(sim, cargoId);
    if (!buyer) throw new Error('No buyer industry found');
    // Empty the buyer input room so the full transferred load is accepted.
    const buyerRuntime = sim.state.recipes[buyer.typeId];
    if (!buyerRuntime) throw new Error('Buyer has no recipe state');
    delete buyerRuntime.stock[cargoId];
    buyerStop.industryId = buyer.id;

    const truckRoute = addRoute(sim, 'Hub feeder', 'truck', [
      { stopId: source.id, tile: source.tile, load: 'load' },
      { stopId: hubTruck.id, tile: hubTruck.tile, load: 'transfer' },
    ]);
    const truck = addFleetVehicle(sim, {
      name: 'Hub Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: bx + 1, y: by + 1 },
      routeId: truckRoute.id,
    });
    truck.currentOrder = 0;

    const trainRoute = addRoute(sim, 'Hub rail seller', 'train', [
      { stopId: railStation.id, tile: railStation.tile, load: 'load' },
      { stopId: buyerStop.id, tile: buyerStop.tile, load: 'noLoad' },
    ]);
    const train = addFleetVehicle(sim, {
      name: 'Hub Train',
      transport: 'train',
      typeId: 'yard_shunter',
      tile: { x: bx + 5, y: by + 5 },
      routeId: trainRoute.id,
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    });
    train.currentOrder = 0;

    const runtime = sim.liveFleetRuntime;
    let sawHubStore = false;
    let delivered = false;
    for (let i = 0; i < 900 && !delivered; i++) {
      const incomeBefore = train.incomeTotal;
      sim.tick();
      if (runtime.transferWorld.lots.some((lot) => lot.ownerCompanyId !== null && lot.stopId !== null)) {
        sawHubStore = true;
      }
      if (train.incomeTotal > incomeBefore) delivered = true;
    }

    expect(sawHubStore).toBe(true);
    expect(delivered).toBe(true);
    expect(train.incomeTotal).toBeGreaterThan(0);
    expect(train.units[1].cargo).toBeNull();
    expect(
      sim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === train.id && entry.amount > 0),
    ).toBe(true);
    expect(truck.alert ?? '').not.toContain('No movement handler');
    expect(train.alert ?? '').not.toContain('No movement handler');

    // Hub state is runtime-only: it is not in GameState and starts empty on load.
    expect('transferWorld' in sim.state).toBe(false);
    expect(JSON.stringify(sim.state).includes('transferWorld')).toBe(false);
    const loaded = Simulation.newGame(SEED);
    loaded.loadState(JSON.parse(JSON.stringify(sim.state)) as GameState);
    expect(loaded.liveFleetRuntime.transferWorld.lots).toEqual([]);
    expect(loaded.liveFleetRuntime.transferVehicles.size).toBe(0);
    expect(loaded.liveFleetRuntime.machines.size).toBe(0);
  });

  test('Simulation.tick moves a live train along rail to its stop', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 4, 3);
    flattenRect(sim, base, 4, 3, 2);
    const startTile = { x: base.x + 1, y: base.y + 1 };
    const entryTile = { x: base.x + 2, y: base.y + 1 };
    const stationTile = { x: base.x + 2, y: base.y + 2 };
    expect(buildRailLine(sim.state, startTile, entryTile).ok).toBe(true);
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    const station = sim.stationAt(stationTile.x, stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    const route = addRoute(sim, 'Train line', 'train', [
      { stopId: station.id, tile: station.tile, load: 'noLoad' },
    ]);
    const train = addFleetVehicle(sim, {
      name: 'Line Train',
      transport: 'train',
      typeId: 'yard_shunter',
      tile: startTile,
      routeId: route.id,
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    });
    train.currentOrder = 0;

    let guard = 0;
    while (train.status !== 'dwelling' && guard++ < 120) sim.tick();
    expect(train.status).toBe('dwelling');
    expect(train.tile).toEqual(entryTile);
    expect(train.tile).not.toEqual(startTile);
    expect(train.alert ?? '').not.toContain('No movement handler');
  });

  test('Simulation.tick moves a live boat along water to its stop', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const size = sim.size;
    const heights = sim.state.heights;
    let stationTile: TileCoord | null = null;
    let startTile: TileCoord | null = null;
    for (let y = 1; y < size && !stationTile; y++) {
      for (let x = 1; x < size; x++) {
        if (heights[y * size + x] <= 0) continue;
        if (heights[(y - 1) * size + x] !== 0) continue;
        if (heights[(y - 1) * size + x - 1] !== 0) continue;
        if (!isFreeLand(sim, x, y)) continue;
        stationTile = { x, y };
        startTile = { x: x - 1, y: y - 1 };
        break;
      }
    }
    expect(stationTile).not.toBeNull();
    expect(startTile).not.toBeNull();
    if (!stationTile || !startTile) return;
    const entryTile = { x: stationTile.x, y: stationTile.y - 1 };
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    const station = sim.stationAt(stationTile.x, stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    const route = addRoute(sim, 'Boat line', 'boat', [
      { stopId: station.id, tile: station.tile, load: 'noLoad' },
    ]);
    const boat = addFleetVehicle(sim, {
      name: 'Line Boat',
      transport: 'boat',
      typeId: 'river_barge',
      tile: startTile,
      routeId: route.id,
    });
    boat.currentOrder = 0;

    let guard = 0;
    while (boat.status !== 'dwelling' && guard++ < 120) sim.tick();
    expect(boat.status).toBe('dwelling');
    expect(boat.tile).toEqual(entryTile);
    expect(boat.tile).not.toEqual(startTile);
    expect(boat.alert ?? '').not.toContain('No movement handler');
  });

  test('Simulation.tick moves a live plane to its stop', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 4, 3);
    const startTile = { x: base.x, y: base.y };
    const stationTile = { x: base.x + 2, y: base.y + 2 };
    const entryTile = { x: base.x + 2, y: base.y + 1 };
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    const station = sim.stationAt(stationTile.x, stationTile.y);
    expect(station).not.toBeNull();
    if (!station) return;
    const route = addRoute(sim, 'Air line', 'plane', [
      { stopId: station.id, tile: station.tile, load: 'noLoad' },
    ]);
    const plane = addFleetVehicle(sim, {
      name: 'Line Plane',
      transport: 'plane',
      typeId: 'sky_hopper',
      tile: startTile,
      routeId: route.id,
    });
    plane.currentOrder = 0;

    let guard = 0;
    while (plane.status !== 'dwelling' && guard++ < 120) sim.tick();
    expect(plane.status).toBe('dwelling');
    expect(plane.tile).toEqual(entryTile);
    expect(plane.tile).not.toEqual(startTile);
    expect(plane.alert ?? '').not.toContain('No movement handler');
  });

  test('same-stop order pays nothing and pay scales with driven distance (FLT-029)', () => {
    // A load order followed by a sell order at the same stop must not mint money.
    const loopSim = Simulation.newGame(SEED);
    loopSim.state.money = 500_000;
    const pair = findRoutePair(loopSim);
    const loopSource = pair.source;
    const loopEntry = { x: loopSource.tile.x, y: loopSource.tile.y - 1 };
    const loopRoute = addRoute(loopSim, 'Same stop loop', 'truck', [
      { stopId: loopSource.id, tile: loopSource.tile, load: 'load' },
      { stopId: loopSource.id, tile: loopSource.tile, load: 'noLoad' },
    ]);
    const loopTruck = addFleetVehicle(loopSim, {
      name: 'Loop Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: loopEntry,
      routeId: loopRoute.id,
    });
    loopTruck.currentOrder = 0;
    const loopMoneyBefore = loopSim.state.money;
    let sawCargo = false;
    for (let i = 0; i < 240; i++) {
      loopSim.tick();
      if (loopTruck.units[0].cargo && loopTruck.units[0].cargo.amount > 0) sawCargo = true;
    }
    expect(sawCargo).toBe(true);
    expect(loopTruck.incomeTotal).toBe(0);
    expect(loopTruck.trips).toBe(0);
    expect(
      loopSim.state.ledger.some((entry) => entry.category === 'delivery' && entry.refId === loopTruck.id),
    ).toBe(false);
    expect(loopSim.state.money).toBeLessThanOrEqual(loopMoneyBefore);

    // Same stops, same producer cargo and same truck: the detour road is 2 tiles longer than the
    // straight road (7 driven tiles vs 5), so it must pay more. Straight-line distance between
    // the stops is 5 in both cases.
    const deliverWithRoad = (detour: boolean): { driven: number; paid: number } => {
      const sim = Simulation.newGame(SEED);
      sim.state.money = 500_000;
      const producer = sim.state.industries.find((ind) => {
        const type = getIndustryType(ind.typeId);
        return (
          type.kind === 'producer' &&
          !!type.outputCargoId &&
          smallTruckFits(type.outputCargoId) &&
          findBuyerFor(sim, type.outputCargoId) !== null
        );
      });
      if (!producer) throw new Error('No producer industry found');
      const producerType = getIndustryType(producer.typeId);
      const cargoId = producerType.outputCargoId;
      if (!cargoId) throw new Error('Producer has no output cargo');
      const buyer = findBuyerFor(sim, cargoId);
      if (!buyer) throw new Error('No buyer industry found');
      const base = findFreeRect(sim, 10, 6);
      flattenRect(sim, base, 10, 6, 2);
      const bx = base.x;
      const by = base.y;
      expect(sim.buildStation(bx + 1, by + 2, 0).ok).toBe(true);
      expect(sim.buildStation(bx + 6, by + 2, 0).ok).toBe(true);
      const source = sim.stationAt(bx + 1, by + 2);
      const sink = sim.stationAt(bx + 6, by + 2);
      if (!source || !sink) throw new Error('Stations were not built');
      source.industryId = producer.id;
      sink.industryId = buyer.id;
      const roadTiles: TileCoord[] = [];
      if (detour) {
        for (let x = bx + 1; x <= bx + 6; x++) roadTiles.push({ x, y: by });
        roadTiles.push({ x: bx + 1, y: by + 1 }, { x: bx + 6, y: by + 1 });
      } else {
        for (let x = bx + 1; x <= bx + 6; x++) roadTiles.push({ x, y: by + 1 });
      }
      for (const tile of roadTiles) expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
      const route = addRoute(sim, detour ? 'Detour line' : 'Straight line', 'truck', [
        { stopId: source.id, tile: source.tile, load: 'load' },
        { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
      ]);
      const start = { x: bx + 1, y: by + 1 };
      const truck = addFleetVehicle(sim, {
        name: 'Pay Truck',
        transport: 'truck',
        typeId: 'small_truck',
        tile: start,
        routeId: route.id,
      });
      truck.currentOrder = 0;
      let driven = 0;
      let paid = 0;
      for (let i = 0; i < 1200 && paid <= 0; i++) {
        const beforeTile = { x: truck.tile.x, y: truck.tile.y };
        const carried = !!truck.units[0].cargo && truck.units[0].cargo.amount > 0;
        sim.tick();
        if (carried) driven += manhattan(truck.tile, beforeTile);
        if (truck.incomeTotal > 0) paid = truck.incomeTotal;
      }
      return { driven, paid };
    };

    const straight = deliverWithRoad(false);
    const detour = deliverWithRoad(true);
    expect(straight.driven).toBe(5);
    expect(detour.driven).toBe(7);
    expect(straight.paid).toBeGreaterThan(0);
    expect(detour.paid).toBeGreaterThan(straight.paid);
  });
});
