import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../../src/data/industries';
import { SETTINGS } from '../../../src/data/settings';
import { getUnitCargoIds } from '../../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../../src/sim/fleet/state';
import {
  createTransferWorld,
  serveHubStop,
  type LoadingDwellOptions,
} from '../../../src/sim/fleet/transfer';
import type { CargoLot, Stop, TransportKind } from '../../../src/sim/fleet/types';
import { deriveHubs } from '../../../src/sim/routes/hubs';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { StationState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;
const SMALL_TRUCK_CARGO_IDS: readonly string[] = (() => {
  const truck = LIVE_VEHICLE_REGISTRY.byId.get('small_truck');
  return truck ? getUnitCargoIds(truck) : [];
})();
const stop: Stop = {
  id: 1,
  kind: 'truck_stop',
  name: 'Stop 1',
  tile: { x: 5, y: 5 },
  orientation: 0,
  tiles: [{ x: 5, y: 5 }],
  bays: 1,
  industryId: null,
};
const hubs = deriveHubs([stop], []);

const baseLoading: LoadingDwellOptions = {
  ticksPerCargoUnit: SETTINGS.loadingTicksPerCargoUnit,
  vehicleLength: 1,
  platformLength: 1,
  ticksPerExtraLength: SETTINGS.loadingTicksPerOverflowUnit,
};

function lot(id: number, amount: number): CargoLot {
  return { id, cargoId: 'grain', amount, ageTicks: 0, sourceId: 42, stopId: 1, ownerCompanyId: null };
}

function loadDwell(amount: number, loading: LoadingDwellOptions | undefined): number {
  const world = createTransferWorld(1, amount > 0 ? [lot(1, amount)] : [], {}, 10);
  const result = serveHubStop(
    world,
    { lots: [], capacity: Math.max(40, amount), accepts: null },
    {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: stop.id,
      hubs,
      loading,
    },
  );
  expect(result.ok).toBe(true);
  expect(result.loaded.reduce((sum, entry) => sum + entry.amount, 0)).toBe(amount);
  return result.dwellTicks;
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

function addRoute(sim: Simulation, name: string, transport: TransportKind, station: StationState): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = [
    {
      id: sim.state.nextId++,
      stopId: station.id,
      tile: { x: station.tile.x, y: station.tile.y },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    },
  ];
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function setupProducerStop(sim: Simulation): { station: StationState; entry: TileCoord } {
  const size = sim.size;
  for (let y = 2; y < size - 1; y++) {
    for (let x = 2; x < size - 1; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (type.kind !== 'producer' || !type.outputCargoId) continue;
      if (!SMALL_TRUCK_CARGO_IDS.includes(type.outputCargoId)) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      const station = sim.stationAt(x, y);
      if (!station || station.industryId === null) continue;
      const entry = { x, y: y - 1 };
      if (!sim.buildRoad(entry.x, entry.y).ok) continue;
      const runtime = sim.state.recipes[industry.typeId];
      if (runtime) runtime.stock[type.outputCargoId] = 60;
      return { station, entry };
    }
  }
  throw new Error('No producer stop spot found');
}

describe('FLT-038 loading time scaling', () => {
  test('moving 40 units takes longer than moving 10, while an empty stop takes base dwell', () => {
    const light = loadDwell(10, baseLoading);
    const heavy = loadDwell(40, baseLoading);
    expect(light).toBeGreaterThan(SETTINGS.stationDwellTicks);
    expect(heavy).toBeGreaterThan(light);

    // An empty stop moves nothing, so even a long vehicle keeps the base dwell.
    const empty = loadDwell(0, { ...baseLoading, vehicleLength: 6, platformLength: 3 });
    expect(empty).toBe(SETTINGS.stationDwellTicks);

    // Omitting the loading options keeps the old base dwell for existing callers.
    expect(loadDwell(40, undefined)).toBe(SETTINGS.stationDwellTicks);
  });

  test('a train longer than the platform takes longer than a short train with the same load', () => {
    const platformLength = 3;
    const shortTrain = loadDwell(40, { ...baseLoading, vehicleLength: 3, platformLength });
    const longTrain = loadDwell(40, { ...baseLoading, vehicleLength: 6, platformLength });
    expect(longTrain).toBeGreaterThan(shortTrain);
    expect(shortTrain).toBeGreaterThan(SETTINGS.stationDwellTicks);
  });

  test('live stop service scales the truck dwell after loading cargo', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { station, entry } = setupProducerStop(sim);
    const route = addRoute(sim, 'Loading time line', 'truck', station);
    const truck = addVehicle(
      sim.fleet,
      {
        name: 'Loading Truck',
        transport: 'truck',
        typeId: 'small_truck',
        tile: { x: entry.x, y: entry.y },
        routeId: route.id,
        currentOrder: 0,
        status: 'idle',
      },
      () => sim.state.nextId++,
    );

    let loaded = false;
    let arrivalDwell = 0;
    for (let i = 0; i < 60 && !loaded; i++) {
      sim.tick();
      const amount = truck.units[0]?.cargo?.amount ?? 0;
      if (amount > 0) {
        loaded = true;
        arrivalDwell = truck.dwellTicks;
      }
    }
    expect(loaded).toBe(true);
    expect(arrivalDwell).toBeGreaterThan(SETTINGS.stationDwellTicks);
    expect(truck.alert ?? '').not.toContain('Stop service failed');
  });
});
