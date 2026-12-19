import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { AIRPORT_KIND_DEFS, buildAirport } from '../../../src/sim/air/airports';
import { DOCK_KIND_DEFS, buildDock } from '../../../src/sim/water/docks';
import { addVehicle } from '../../../src/sim/fleet/state';
import { collectLiveStops } from '../../../src/sim/fleet/liveTick';
import { liveVehicleType } from '../../../src/sim/fleet/liveMovement';
import {
  BREAKDOWN_ALERT,
  applyReliabilityIncident,
  serviceVehicle,
} from '../../../src/sim/fleet/service';
import { deriveHubs } from '../../../src/sim/routes/hubs';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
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

function findFreeTiles(sim: Simulation, count: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let y = 1; y < sim.size - 1 && tiles.length < count; y++) {
    for (let x = 1; x < sim.size - 1 && tiles.length < count; x++) {
      if (isFreeLand(sim, x, y)) tiles.push({ x, y });
    }
  }
  if (tiles.length < count) throw new Error(`No ${count} free tiles found`);
  return tiles;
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
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

// Two truck stops one tile west and east of the start tile. Order 0 is the east stop (entryA)
// and order 1 is the west stop (entryB), so a wrongly consumed stop visit sends the vehicle west.
function setupTwoStopRoad(sim: Simulation): {
  stopA: StationState;
  stopB: StationState;
  entryA: TileCoord;
  entryB: TileCoord;
  startTile: TileCoord;
} {
  const base = findFreeRect(sim, 5, 4);
  flattenRect(sim, base, 5, 4, 2);
  const bx = base.x;
  const by = base.y;
  for (let x = bx; x <= bx + 2; x++) {
    expect(sim.buildRoad(x, by + 1).ok).toBe(true);
  }
  expect(sim.buildStation(bx + 2, by + 2, 0).ok).toBe(true);
  expect(sim.buildStation(bx, by + 2, 0).ok).toBe(true);
  const stopA = sim.stationAt(bx + 2, by + 2);
  const stopB = sim.stationAt(bx, by + 2);
  expect(stopA).not.toBeNull();
  expect(stopB).not.toBeNull();
  if (!stopA || !stopB) throw new Error('Truck stops were not built');
  return {
    stopA,
    stopB,
    entryA: { x: bx + 2, y: by + 1 },
    entryB: { x: bx, y: by + 1 },
    startTile: { x: bx + 1, y: by + 1 },
  };
}

function startDrivingToStopA(sim: Simulation): {
  truck: VehicleState;
  entryA: TileCoord;
  entryB: TileCoord;
} {
  const setup = setupTwoStopRoad(sim);
  const route = addRoute(sim, 'Short truck line', 'truck', [
    { stopId: setup.stopA.id, tile: setup.stopA.tile, load: 'noLoad' },
    { stopId: setup.stopB.id, tile: setup.stopB.tile, load: 'noLoad' },
  ]);
  const truck = addFleetVehicle(sim, {
    name: 'Breakdown Truck',
    transport: 'truck',
    typeId: 'small_truck',
    tile: setup.startTile,
    routeId: route.id,
  });
  truck.currentOrder = 0;
  // Tick 1 plans the leg; tick 2 moves the truck part way along it.
  sim.tick();
  sim.tick();
  expect(truck.status).toBe('driving');
  expect(truck.currentOrder).toBe(0);
  expect(truck.path).toEqual([setup.startTile, setup.entryA]);
  expect(truck.progress).toBeGreaterThan(0);
  return { truck, entryA: setup.entryA, entryB: setup.entryB };
}

function makeCoastState(): GameState {
  const size = 12;
  const heights = new Array<number>(size * size).fill(1);
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) heights[y * size + x] = 0;
  }
  return {
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money: 200_000,
    buildSpend: 0,
    nextId: 1,
    stations: [],
  } as unknown as GameState;
}

describe('FLT-027 live fleet tick correctness', () => {
  test('Simulation.tick charges daily running cost for boats, planes, trains and Stage 2/3 trucks', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const specs: { transport: TransportKind; typeId: string; label: string }[] = [
      { transport: 'plane', typeId: 'sky_hopper', label: 'Sky Hopper 1' },
      { transport: 'boat', typeId: 'river_barge', label: 'River Barge 1' },
      { transport: 'train', typeId: 'yard_shunter', label: 'Shunter 1' },
      { transport: 'truck', typeId: 'yard_tractor', label: 'Yard Tractor 1' },
      { transport: 'truck', typeId: 'e_tipper', label: 'E-Tipper 1' },
    ];
    const tiles = findFreeTiles(sim, specs.length);
    const vehicles = specs.map((spec, index) => {
      const vehicle = addFleetVehicle(sim, {
        name: spec.label,
        transport: spec.transport,
        typeId: spec.typeId,
        tile: tiles[index],
      });
      const cost = liveVehicleType(spec.typeId)?.runningCostPerDay ?? 0;
      expect(cost).toBeGreaterThan(0);
      return { vehicle, cost };
    });
    const totalCost = vehicles.reduce((sum, entry) => sum + entry.cost, 0);
    const moneyBefore = sim.state.money;

    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();

    expect(sim.state.day).toBe(1);
    for (const { vehicle, cost } of vehicles) {
      expect(vehicle.runningCostTotal).toBe(cost);
    }
    expect(sim.state.money).toBe(moneyBefore - totalCost);
  });

  test('a mid-drive breakdown holds the truck, replans the same order and keeps the breakdown alert until service', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { truck, entryA, entryB } = startDrivingToStopA(sim);
    const holdTile = { x: truck.tile.x, y: truck.tile.y };

    const incident = applyReliabilityIncident(truck, { kind: 'breakdown', delayTicks: 4 });
    expect(incident.ok).toBe(true);
    expect(truck.status).toBe('dwelling');
    expect(truck.path).toEqual([]);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);

    // The hold ticks pass in place: no stop service, no order change, alert stays.
    for (let i = 0; i < 4; i++) sim.tick();
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(holdTile);
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);

    // Recovery replans order 0 (stop A, east) from the current tile, not order 1 (stop B, west).
    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path[truck.path.length - 1]).toEqual(entryA);
    expect(truck.path).not.toContainEqual(entryB);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);

    // The truck reaches the original stop with the breakdown alert still set.
    let guard = 0;
    while (!(truck.status === 'dwelling' && truck.currentOrder === 0 && truck.tile.x === entryA.x && truck.tile.y === entryA.y)) {
      sim.tick();
      if (guard++ > 20) break;
    }
    expect(guard).toBeLessThanOrEqual(20);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(entryA);
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert).toBe(BREAKDOWN_ALERT);

    // Only depot service clears the breakdown alert.
    const depotRect = findFreeRect(sim, 3, 2);
    const depotTile = { x: depotRect.x + 1, y: depotRect.y };
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    truck.status = 'idle';
    truck.path = [];
    truck.dwellTicks = 0;
    truck.dwellReason = null;
    truck.currentOrder = -1;
    truck.tile = { x: depot.tile.x, y: depot.tile.y };
    truck.units[0].condition = 0.5;
    const serviced = serviceVehicle(sim.state, { vehicleId: truck.id, depotId: depot.id });
    expect(serviced.ok).toBe(true);
    expect(truck.alert).toBeNull();
  });

  test('a mid-drive delay holds the truck and replans the same order without a breakdown alert', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { truck, entryA } = startDrivingToStopA(sim);
    const holdTile = { x: truck.tile.x, y: truck.tile.y };

    const incident = applyReliabilityIncident(truck, { kind: 'delay', delayTicks: 3 });
    expect(incident.ok).toBe(true);
    expect(truck.status).toBe('dwelling');
    expect(truck.alert).toBeNull();

    for (let i = 0; i < 3; i++) sim.tick();
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(holdTile);
    expect(truck.currentOrder).toBe(0);

    sim.tick();
    expect(truck.status).toBe('driving');
    expect(truck.currentOrder).toBe(0);
    expect(truck.tile).toEqual(holdTile);
    expect(truck.path[truck.path.length - 1]).toEqual(entryA);
    expect(truck.alert).toBeNull();

    let guard = 0;
    while (!(truck.status === 'dwelling' && truck.tile.x === entryA.x && truck.tile.y === entryA.y)) {
      sim.tick();
      if (guard++ > 20) break;
    }
    expect(guard).toBeLessThanOrEqual(20);
    expect(truck.status).toBe('dwelling');
    expect(truck.tile).toEqual(entryA);
    expect(truck.currentOrder).toBe(0);
    expect(truck.alert).toBeNull();
  });

  test('collectLiveStops keeps docks and airports but drops boatyards and hangars from stops and hubs', () => {
    const state = makeCoastState();
    const river = buildDock(state, 'river_dock', { x: 10, y: 9 }, { name: 'River Quay' });
    const yard = buildDock(state, 'boatyard', { x: 3, y: 1 }, { name: 'Boat Yard' });
    const strip = buildAirport(state, 'airstrip', { x: 0, y: 0 }, { name: 'North Field' });
    const hangar = buildAirport(state, 'hangar', { x: 0, y: 10 }, { name: 'Main Hangar' });
    expect(river.ok).toBe(true);
    expect(yard.ok).toBe(true);
    expect(strip.ok).toBe(true);
    expect(hangar.ok).toBe(true);
    if (!river.ok || !yard.ok || !strip.ok || !hangar.ok) return;
    expect(DOCK_KIND_DEFS.boatyard.role).toBe('depot');
    expect(AIRPORT_KIND_DEFS.hangar.role).toBe('hangar');

    const stops = collectLiveStops(state);
    const infoIds = stops.infos.map((stop) => stop.id);
    expect(infoIds).toContain(river.dock.id);
    expect(infoIds).toContain(strip.airport.id);
    expect(infoIds).not.toContain(yard.dock.id);
    expect(infoIds).not.toContain(hangar.airport.id);
    expect(stops.infos.map((stop) => stop.kind).sort()).toEqual(['airport', 'dock']);
    expect(stops.definitions.map((stop) => stop.id).sort((a, b) => a - b)).toEqual(
      [river.dock.id, strip.airport.id].sort((a, b) => a - b),
    );
    // The boatyard sits next to the airstrip: if it were a stop, they would form a dock+airport
    // hub. Filtering keeps it out of every hub.
    expect(deriveHubs(stops.definitions)).toEqual([]);
  });
});

