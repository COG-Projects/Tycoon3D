import { describe, expect, test } from 'bun:test';
import { addVehicle, removeVehicle } from '../../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailLine } from '../../../src/sim/rail/graph';
import { buildRailStation } from '../../../src/sim/rail/stations';
import { RailReservationQueue } from '../../../src/sim/rail/reservations';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import { Simulation } from '../../../src/sim/simulation';
import type { TileCoord } from '../../../src/sim/types';

const SEED = 31337;

function tileKey(tile: Readonly<TileCoord>): string {
  return `${tile.x},${tile.y}`;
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
  inputs: { stopId: number; tile: TileCoord }[],
): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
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

interface RailLine {
  sim: Simulation;
  entry: TileCoord;
  route: Route;
  path: TileCoord[];
}

function setupStraightLine(): RailLine {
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
    bays: 1,
    name: 'Live Reservation Station',
  });
  expect(built.ok).toBe(true);
  if (!built.station) throw new Error('Rail station was not built');
  const stationTile = { x: built.station.tile.x, y: built.station.tile.y };
  const entry = { x: built.station.entry.x, y: built.station.entry.y };
  const route = addRoute(sim, 'Live reservation line', 'train', [{ stopId: built.station.id, tile: stationTile }]);
  const path: TileCoord[] = [];
  for (let x = bx + 1; x <= entry.x; x++) path.push({ x, y: entry.y });
  return { sim, entry, route, path };
}

function addSyntheticTrain(
  sim: Simulation,
  name: string,
  tiles: readonly TileCoord[],
  status: VehicleState['status'],
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name,
      transport: 'train',
      typeId: 'yard_shunter',
      tile: { x: tiles[0]!.x, y: tiles[0]!.y },
      path: tiles.map((tile) => ({ x: tile.x, y: tile.y })),
      pathIndex: 0,
      status,
      units: [{ typeId: 'yard_shunter' }],
    },
    () => sim.state.nextId++,
  );
}

describe('RD-035 live tick owns and releases rail reservations', () => {
  test('live tick runtime owns the rail reservation queue and table from creation', () => {
    const sim = Simulation.newGame(SEED);
    const runtime = sim.liveFleetRuntime;
    expect(runtime.railReservations).toBeInstanceOf(RailReservationQueue);
    expect(runtime.railReservations.table.tileCount).toBe(0);
    expect(runtime.railReservations.waitingCount).toBe(0);
    expect(runtime.railReservationVersion).toBeNull();

    const queue = runtime.railReservations;
    sim.tick();
    expect(sim.liveFleetRuntime.railReservations).toBe(queue);
    expect(runtime.railReservationVersion).toBe(sim.state.rail?.graphVersion ?? 0);
  });

  test('train handler reserves through the runtime queue and releases on arrival and dwell', () => {
    const { sim, entry, route, path } = setupStraightLine();
    const queue = sim.liveFleetRuntime.railReservations;
    const train = addTrain(sim, 'Live Reservation Train', path[0]!, route.id);
    sim.tick();

    expect(train.status).toBe('driving');
    expect(queue.table.reservationOf(train.id)).not.toBeNull();
    expect(queue.table.tilesOf(train.id).map(tileKey)).toEqual(train.path.map(tileKey));
    expect(queue.table.holderAt(entry.x, entry.y)).toBe(train.id);

    let arrived = false;
    for (let i = 0; i < 300 && !arrived; i++) {
      sim.tick();
      if (train.status === 'dwelling' && train.tile.x === entry.x && train.tile.y === entry.y) arrived = true;
    }
    expect(arrived).toBe(true);
    expect(queue.table.reservationOf(train.id)).toBeNull();
    expect(queue.table.tileCount).toBe(0);

    // A stale claim left on a dwelling/loading train is released by the next tick.
    queue.request(train.id, [entry]);
    expect(queue.table.reservationOf(train.id)).not.toBeNull();
    sim.tick();
    expect(queue.table.reservationOf(train.id)).toBeNull();
    expect(queue.table.tileCount).toBe(0);
  });

  test('tick releases reservations for paused, dwelling, loading, sold and removed trains', () => {
    const tiles: TileCoord[] = [
      { x: 4, y: 4 },
      { x: 5, y: 4 },
      { x: 6, y: 4 },
    ];
    const cases: Array<{
      label: string;
      apply: (sim: Simulation, train: VehicleState, tiles: TileCoord[]) => void;
    }> = [
      {
        label: 'stops driving (paused)',
        apply: (_sim, train) => {
          train.status = 'paused';
        },
      },
      {
        label: 'dwells',
        apply: (_sim, train) => {
          train.status = 'dwelling';
          train.dwellReason = 'dwell';
          train.dwellTicks = 5;
        },
      },
      {
        label: 'loads',
        apply: (_sim, train) => {
          train.status = 'dwelling';
          train.dwellReason = 'fullLoad';
          train.dwellTicks = 0;
        },
      },
      {
        label: 'is sold',
        apply: (_sim, train) => {
          train.status = 'sold';
        },
      },
      {
        label: 'is removed',
        apply: (sim, train) => {
          expect(removeVehicle(sim.fleet, train.id)).not.toBeNull();
        },
      },
    ];

    for (const entry of cases) {
      const sim = Simulation.newGame(SEED);
      sim.tick();
      const queue = sim.liveFleetRuntime.railReservations;
      const train = addSyntheticTrain(sim, entry.label, tiles, 'driving');
      const result = queue.request(train.id, tiles);
      expect(result.ok).toBe(true);
      expect(result.status).toBe('reserved');
      expect(queue.table.holderAt(5, 4)).toBe(train.id);

      entry.apply(sim, train, tiles);
      sim.tick();

      expect(queue.table.reservationOf(train.id)).toBeNull();
      expect(queue.table.tileCount).toBe(0);
      expect(queue.table.trainCount).toBe(0);
      expect(queue.waitingCount).toBe(0);
      expect(queue.table.holderAt(5, 4)).toBeNull();
    }
  });

  test('a stale claim does not block the line: the tick releases it and promotes an active waiter', () => {
    const { sim, entry, route, path } = setupStraightLine();
    sim.tick();
    const queue = sim.liveFleetRuntime.railReservations;
    const train = addTrain(sim, 'Waiting Live Train', path[0]!, route.id);
    train.path = path.map((tile) => ({ x: tile.x, y: tile.y }));
    train.pathIndex = 0;
    train.status = 'driving';

    // A stale holder (no longer in the fleet) reserves the station entry tile.
    const staleId = 9_001;
    const stale = queue.request(staleId, [entry]);
    expect(stale.ok).toBe(true);
    expect(stale.status).toBe('reserved');
    // A stale waiter ahead of the active train is removed from the queue too.
    const staleWaiterId = 9_002;
    const staleWait = queue.request(staleWaiterId, [entry]);
    expect(staleWait.ok).toBe(true);
    expect(staleWait.status).toBe('waiting');
    expect(queue.waiting()).toEqual([staleWaiterId]);
    const waiting = queue.request(train.id, path);
    expect(waiting.ok).toBe(true);
    expect(waiting.status).toBe('waiting');
    expect(queue.waiting()).toEqual([staleWaiterId, train.id]);
    expect(queue.table.reservationOf(train.id)).toBeNull();

    sim.tick();

    expect(queue.table.reservationOf(staleId)).toBeNull();
    expect(queue.table.reservationOf(staleWaiterId)).toBeNull();
    expect(queue.table.reservationOf(train.id)).not.toBeNull();
    expect(queue.waiting()).toEqual([]);
    expect(train.status).toBe('driving');
    expect(queue.table.reservationOf(train.id)!.tiles.map(tileKey)).toContain(tileKey(entry));
  });
});
