import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../../src/data/industries';
import { getUnitCargoIds } from '../../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailLine } from '../../../src/sim/rail/graph';
import { buildRailStation } from '../../../src/sim/rail/stations';
import { getQueueEntry, getStopQueue } from '../../../src/sim/roads/queues';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { StationState, TileCoord } from '../../../src/sim/types';

const SEED = 31337;
const SMALL_TRUCK_CARGO_IDS: readonly string[] = (() => {
  const truck = LIVE_VEHICLE_REGISTRY.byId.get('small_truck');
  return truck ? getUnitCargoIds(truck) : [];
})();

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
  inputs: { stopId: number; tile: TileCoord; load: RouteOrder['load'] }[],
): Route {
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

function addTruck(sim: Simulation, name: string, tile: TileCoord, routeId: number): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name,
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: tile.x, y: tile.y },
      routeId,
      currentOrder: 0,
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

function addTrain(sim: Simulation, name: string, tile: TileCoord, routeId: number): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name,
      transport: 'train',
      typeId: 'yard_shunter',
      tile: { x: tile.x, y: tile.y },
      routeId,
      currentOrder: 0,
      status: 'idle',
      units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
    },
    () => sim.state.nextId++,
  );
}

function cargoAmount(vehicle: VehicleState): number {
  return vehicle.units[0]?.cargo?.amount ?? 0;
}

// Build a one-bay truck stop next to a producer and seed the producer with output cargo.
function setupProducerStop(): { sim: Simulation; station: StationState; entry: TileCoord } {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 500_000;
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
      return { sim, station, entry };
    }
  }
  throw new Error('No producer stop spot found');
}

function setupRailStation(bays: number): {
  sim: Simulation;
  stationId: number;
  entry: TileCoord;
  route: Route;
} {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 500_000;
  const base = findFreeRect(sim, 10, 7);
  flattenRect(sim, base, 10, 7, 2);
  const bx = base.x;
  const by = base.y;
  const trackY = by + 5;
  expect(buildRailLine(sim.state, { x: bx + 1, y: trackY }, { x: bx + 6, y: trackY }).ok).toBe(true);
  const built = buildRailStation(sim.state, {
    tile: { x: bx + 5, y: by + 4 },
    orientation: 2,
    bays,
    name: `${bays}-bay station`,
  });
  expect(built.ok).toBe(true);
  if (!built.station) throw new Error('Rail station was not built');
  const entry = { x: built.station.entry.x, y: built.station.entry.y };
  const route = addRoute(sim, 'Rail queue line', 'train', [
    { stopId: built.station.id, tile: built.station.tile, load: 'noLoad' },
  ]);
  return { sim, stationId: built.station.id, entry, route };
}

describe('FLT-037 live bay queue for stops and stations', () => {
  test('two trucks at a 1-bay stop do not load in the same tick; the second waits and loads later', () => {
    const { sim, station, entry } = setupProducerStop();
    const route = addRoute(sim, 'Two trucks one bay', 'truck', [
      { stopId: station.id, tile: station.tile, load: 'load' },
    ]);
    const first = addTruck(sim, 'First Truck', entry, route.id);
    const second = addTruck(sim, 'Second Truck', entry, route.id);

    let arrivalTick = -1;
    for (let i = 0; i < 30 && arrivalTick === -1; i++) {
      sim.tick();
      if (
        getQueueEntry(sim.state, station.id, first.id) &&
        getQueueEntry(sim.state, station.id, second.id)
      ) {
        arrivalTick = i;
      }
    }
    expect(arrivalTick).toBeGreaterThanOrEqual(0);

    const firstEntry = getQueueEntry(sim.state, station.id, first.id);
    const secondEntry = getQueueEntry(sim.state, station.id, second.id);
    expect(firstEntry?.status).toBe('servicing');
    expect(firstEntry?.bay).toBe(0);
    expect(secondEntry?.status).toBe('waiting');
    expect(secondEntry?.bay).toBeNull();
    expect(cargoAmount(first)).toBeGreaterThan(0);
    expect(cargoAmount(second)).toBe(0);
    expect(second.alert ?? '').toContain('Waiting for a free bay');
    const queue = getStopQueue(sim.state, station.id);
    expect(queue?.bays).toBe(1);
    expect(queue?.occupied.length).toBe(1);
    expect(queue?.waiting.length).toBe(1);

    // The first truck finishes its dwell, releases the bay and the second truck loads.
    let secondLoaded = false;
    for (let i = 0; i < 60 && !secondLoaded; i++) {
      sim.tick();
      if (cargoAmount(second) > 0) secondLoaded = true;
    }
    expect(secondLoaded).toBe(true);
    expect(cargoAmount(first)).toBeGreaterThan(0);
    expect(second.alert ?? '').not.toContain('Waiting for a free bay');
  });

  test('a 2-bay station serves both trains in the same tick', () => {
    const { sim, stationId, entry, route } = setupRailStation(2);
    const first = addTrain(sim, 'First Train', entry, route.id);
    const second = addTrain(sim, 'Second Train', entry, route.id);

    sim.tick();

    expect(first.status).toBe('dwelling');
    expect(second.status).toBe('dwelling');
    expect(first.alert ?? '').toBe('');
    expect(second.alert ?? '').toBe('');
    const firstEntry = getQueueEntry(sim.state, stationId, first.id);
    const secondEntry = getQueueEntry(sim.state, stationId, second.id);
    expect(firstEntry?.status).toBe('servicing');
    expect(secondEntry?.status).toBe('servicing');
    expect([firstEntry?.bay, secondEntry?.bay].sort()).toEqual([0, 1]);
    const queue = getStopQueue(sim.state, stationId);
    expect(queue?.occupied.length).toBe(2);
    expect(queue?.waiting.length).toBe(0);
  });

  test('a full 1-bay station holds the second train with a queue alert until the bay frees', () => {
    const { sim, stationId, entry, route } = setupRailStation(1);
    const first = addTrain(sim, 'Holder Train', entry, route.id);
    const second = addTrain(sim, 'Waiting Train', entry, route.id);

    sim.tick();

    expect(first.status).toBe('dwelling');
    expect(second.status).toBe('dwelling');
    expect(getQueueEntry(sim.state, stationId, first.id)?.status).toBe('servicing');
    expect(getQueueEntry(sim.state, stationId, second.id)?.status).toBe('waiting');
    expect(second.alert ?? '').toContain('Waiting for a free bay');
    expect(second.alert ?? '').toContain(`station ${stationId}`);
    expect(getQueueEntry(sim.state, stationId, first.id)?.stopId).toBe(stationId);

    let secondServed = false;
    for (let i = 0; i < 40 && !secondServed; i++) {
      sim.tick();
      const entryNow = getQueueEntry(sim.state, stationId, second.id);
      if (entryNow?.status === 'servicing' && !(second.alert ?? '').includes('Waiting for a free bay')) {
        secondServed = true;
      }
    }
    expect(secondServed).toBe(true);
    // The first train released its bay and may already queue again for its next loop.
  });
});
