import { describe, expect, test } from 'bun:test';
import { addVehicle } from '../../../src/sim/fleet/state';
import { DEFAULT_MOVEMENT_HANDLERS } from '../../../src/sim/fleet/stateMachine';
import type { TransportKind, VehicleState } from '../../../src/sim/fleet/types';
import { buildRailLine, buildRailTile, getRailGraph } from '../../../src/sim/rail/graph';
import { buildRailSignal } from '../../../src/sim/rail/signals';
import { buildRailStation } from '../../../src/sim/rail/stations';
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

function atEntry(train: VehicleState, entry: TileCoord): boolean {
  return train.tile.x === entry.x && train.tile.y === entry.y;
}

interface RailSetup {
  sim: Simulation;
  bx: number;
  by: number;
  entry: TileCoord;
  route: Route;
  stationId: number;
  stationTile: TileCoord;
}

function setupStraightLine(): RailSetup {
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
    name: 'Reservation Station',
  });
  expect(built.ok).toBe(true);
  if (!built.station) throw new Error('Rail station was not built');
  const stationTile = { x: built.station.tile.x, y: built.station.tile.y };
  const entry = { x: built.station.entry.x, y: built.station.entry.y };
  const route = addRoute(sim, 'Reservation line', 'train', [{ stopId: built.station.id, tile: stationTile }]);
  return { sim, bx, by, entry, route, stationId: built.station.id, stationTile };
}

interface YSetup {
  sim: Simulation;
  bx: number;
  by: number;
  west: { id: number; entry: TileCoord; tile: TileCoord };
  east: { id: number; entry: TileCoord; tile: TileCoord };
  side: { id: number; entry: TileCoord; tile: TileCoord };
}

// Y junction at (bx+7, by+7): west arm x=bx+1..bx+6, east arm x=bx+8..bx+14,
// north arm x=bx+7, y=by+2..by+6. A separate straight side line sits at y=by+12.
function setupYJunction(): YSetup {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 800_000;
  const base = findFreeRect(sim, 16, 15);
  flattenRect(sim, base, 16, 15, 2);
  const bx = base.x;
  const by = base.y;
  const jy = by + 7;
  expect(buildRailLine(sim.state, { x: bx + 1, y: jy }, { x: bx + 6, y: jy }).ok).toBe(true);
  expect(buildRailLine(sim.state, { x: bx + 8, y: jy }, { x: bx + 14, y: jy }).ok).toBe(true);
  expect(buildRailLine(sim.state, { x: bx + 7, y: by + 2 }, { x: bx + 7, y: by + 6 }).ok).toBe(true);
  expect(buildRailTile(sim.state, bx + 7, jy).ok).toBe(true);
  expect(buildRailLine(sim.state, { x: bx + 1, y: by + 12 }, { x: bx + 6, y: by + 12 }).ok).toBe(true);

  const westBuilt = buildRailStation(sim.state, {
    tile: { x: bx + 3, y: by + 6 },
    orientation: 2,
    bays: 1,
    name: 'West Station',
  });
  const eastBuilt = buildRailStation(sim.state, {
    tile: { x: bx + 11, y: by + 6 },
    orientation: 2,
    bays: 1,
    name: 'East Station',
  });
  const sideBuilt = buildRailStation(sim.state, {
    tile: { x: bx + 4, y: by + 11 },
    orientation: 2,
    bays: 1,
    name: 'Side Station',
  });
  expect(westBuilt.ok).toBe(true);
  expect(eastBuilt.ok).toBe(true);
  expect(sideBuilt.ok).toBe(true);
  if (!westBuilt.station || !eastBuilt.station || !sideBuilt.station) {
    throw new Error('Y junction stations were not built');
  }
  const pack = (station: typeof westBuilt.station) => ({
    id: station.id,
    entry: { x: station.entry.x, y: station.entry.y },
    tile: { x: station.tile.x, y: station.tile.y },
  });
  return { sim, bx, by, west: pack(westBuilt.station), east: pack(eastBuilt.station), side: pack(sideBuilt.station) };
}

describe('RD-034 live trains use rail reservations and one-way edges', () => {
  test('planLeg reserves the live path and releases tiles as the train moves, replans and arrives', () => {
    const { sim, bx, entry, route, stationId, stationTile } = setupStraightLine();
    const trackY = entry.y;
    const train = addTrain(sim, 'Reservation Train', { x: bx + 1, y: trackY }, route.id);

    sim.tick();
    const runtime = sim.liveFleetRuntime;
    const queue = runtime.railReservations;
    expect(queue).toBeDefined();
    if (!queue) return;
    expect(train.status).toBe('driving');
    const first = queue.table.reservationOf(train.id);
    expect(first).not.toBeNull();
    expect(first!.path).not.toBeNull();
    expect(first!.tiles.map(tileKey)).toEqual(train.path.map(tileKey));
    expect(queue.table.holderAt(bx + 1, trackY)).toBe(train.id);
    expect(queue.table.holderAt(entry.x, entry.y)).toBe(train.id);

    // As the train moves, each tile it leaves is released.
    let leftStart = false;
    for (let i = 0; i < 120 && !leftStart; i++) {
      sim.tick();
      if (train.tile.x > bx + 1) leftStart = true;
    }
    expect(leftStart).toBe(true);
    expect(queue.table.holderAt(bx + 1, trackY)).toBeNull();
    const currentTile = { x: train.tile.x, y: train.tile.y };
    expect(queue.table.holderAt(currentTile.x, currentTile.y)).toBe(train.id);

    // A replan releases the old reservation and reserves the chosen path once.
    const handler = DEFAULT_MOVEMENT_HANDLERS.train;
    expect(handler).toBeDefined();
    if (!handler) return;
    const stop = {
      id: stationId,
      kind: 'rail_station' as const,
      tile: { x: stationTile.x, y: stationTile.y },
      entryTile: { x: entry.x, y: entry.y },
      active: true,
    };
    const world = {
      mapSize: sim.size,
      roads: sim.state.roads,
      version: sim.state.rail?.graphVersion ?? 0,
      data: { state: sim.state, rail: runtime },
    };
    const request = { vehicle: train, order: route.orders[0]!, stop, route, world };
    const replanned = handler.planLeg(request);
    expect(replanned.ok).toBe(true);
    if (!replanned.ok) return;
    const afterReplan = queue.table.reservationOf(train.id);
    expect(afterReplan).not.toBeNull();
    expect(afterReplan!.tiles.map(tileKey)).toEqual(replanned.path.map(tileKey));
    expect(queue.table.tileCount).toBe(new Set(replanned.path.map(tileKey)).size);
    expect(queue.table.holderAt(bx + 1, trackY)).toBeNull();

    // On arrival every reserved tile is released.
    let arrived = false;
    for (let i = 0; i < 240 && !arrived; i++) {
      sim.tick();
      if (train.status === 'dwelling' && atEntry(train, entry)) arrived = true;
    }
    expect(arrived).toBe(true);
    expect(queue.table.reservationOf(train.id)).toBeNull();
    expect(queue.table.tileCount).toBe(0);
    expect(queue.waitingCount).toBe(0);
  });

  test('two live trains on different Y-junction branches reserve and proceed at the same time', () => {
    const { sim, bx, by, west, east } = setupYJunction();
    const graph = getRailGraph(sim.state);
    // Both branches sit in one automatic block; whole-block occupancy would stop one train.
    expect(graph.blockAt(bx + 7, by + 7)).toBe(graph.blockAt(bx + 1, by + 7));
    expect(graph.blockAt(bx + 7, by + 5)).toBe(graph.blockAt(bx + 1, by + 7));

    const northRoute = addRoute(sim, 'North to East', 'train', [{ stopId: east.id, tile: east.tile }]);
    const westRoute = addRoute(sim, 'West local', 'train', [{ stopId: west.id, tile: west.tile }]);
    const northTrain = addTrain(sim, 'North Branch Train', { x: bx + 7, y: by + 4 }, northRoute.id);
    const westTrain = addTrain(sim, 'West Branch Train', { x: bx + 1, y: by + 7 }, westRoute.id);

    sim.tick();
    const queue = sim.liveFleetRuntime.railReservations;
    expect(queue).toBeDefined();
    if (!queue) return;
    expect(queue.table.reservations().map((reservation) => reservation.trainId).sort((a, b) => a - b)).toEqual(
      [northTrain.id, westTrain.id].sort((a, b) => a - b),
    );
    const northTiles = new Set(queue.table.tilesOf(northTrain.id).map(tileKey));
    const westTiles = queue.table.tilesOf(westTrain.id).map(tileKey);
    expect(westTiles.some((key) => northTiles.has(key))).toBe(false);

    let northArrivalTick = -1;
    let westArrivalTick = -1;
    let westWaitAlert = false;
    for (let i = 0; i < 600 && (northArrivalTick < 0 || westArrivalTick < 0); i++) {
      sim.tick();
      const tick = i + 1;
      if ((westTrain.alert ?? '').toLowerCase().includes('rail block')) westWaitAlert = true;
      if (westArrivalTick < 0 && westTrain.status === 'dwelling' && atEntry(westTrain, west.entry)) {
        westArrivalTick = tick;
      }
      if (northArrivalTick < 0 && northTrain.status === 'dwelling' && atEntry(northTrain, east.entry)) {
        northArrivalTick = tick;
      }
    }

    expect(northArrivalTick).toBeGreaterThanOrEqual(0);
    expect(westArrivalTick).toBeGreaterThanOrEqual(0);
    // The short west branch finishes while the north train is still driving through the junction.
    expect(westArrivalTick).toBeLessThan(northArrivalTick);
    expect(westWaitAlert).toBe(false);
    expect(queue.table.trainCount).toBe(0);
    expect(queue.waitingCount).toBe(0);
  });

  test('live trains merging through one junction serialize in FIFO order while a side line keeps moving', () => {
    const { sim, bx, by, west, side } = setupYJunction();
    const westRoute = addRoute(sim, 'Merge to West', 'train', [{ stopId: west.id, tile: west.tile }]);
    const sideRoute = addRoute(sim, 'Side line', 'train', [{ stopId: side.id, tile: side.tile }]);
    const northTrain = addTrain(sim, 'North Merge Train', { x: bx + 7, y: by + 4 }, westRoute.id);
    const eastFirst = addTrain(sim, 'East Merge One', { x: bx + 12, y: by + 7 }, westRoute.id);
    const eastSecond = addTrain(sim, 'East Merge Two', { x: bx + 14, y: by + 7 }, westRoute.id);
    const sideTrain = addTrain(sim, 'Side Line Train', { x: bx + 1, y: by + 12 }, sideRoute.id);

    const waitSeen = new Set<number>();
    let queueOrderSeen = false;
    let northArrivalTick = -1;
    let eastFirstArrivalTick = -1;
    let eastSecondArrivalTick = -1;
    let sideArrivalTick = -1;
    let sideWaitAlert = false;

    for (let i = 0; i < 1200; i++) {
      sim.tick();
      const tick = i + 1;
      for (const train of [eastFirst, eastSecond]) {
        if ((train.alert ?? '').toLowerCase().includes('rail block')) waitSeen.add(train.id);
      }
      if ((sideTrain.alert ?? '').toLowerCase().includes('rail block')) sideWaitAlert = true;
      const queue = sim.liveFleetRuntime.railReservations;
      if (queue && queue.waiting().length === 2 && queue.waiting()[0] === eastFirst.id && queue.waiting()[1] === eastSecond.id) {
        queueOrderSeen = true;
      }
      if (sideArrivalTick < 0 && sideTrain.status === 'dwelling' && atEntry(sideTrain, side.entry)) {
        sideArrivalTick = tick;
      }
      if (northArrivalTick < 0 && northTrain.status === 'dwelling' && atEntry(northTrain, west.entry)) {
        northArrivalTick = tick;
      }
      if (eastFirstArrivalTick < 0 && eastFirst.status === 'dwelling' && atEntry(eastFirst, west.entry)) {
        eastFirstArrivalTick = tick;
      }
      if (eastSecondArrivalTick < 0 && eastSecond.status === 'dwelling' && atEntry(eastSecond, west.entry)) {
        eastSecondArrivalTick = tick;
      }
      if (
        northArrivalTick >= 0 &&
        eastFirstArrivalTick >= 0 &&
        eastSecondArrivalTick >= 0 &&
        sideArrivalTick >= 0
      ) {
        break;
      }
    }

    expect(northArrivalTick).toBeGreaterThanOrEqual(0);
    expect(eastFirstArrivalTick).toBeGreaterThanOrEqual(0);
    expect(eastSecondArrivalTick).toBeGreaterThanOrEqual(0);
    expect(sideArrivalTick).toBeGreaterThanOrEqual(0);
    expect(waitSeen.has(eastFirst.id)).toBe(true);
    expect(waitSeen.has(eastSecond.id)).toBe(true);
    expect(queueOrderSeen).toBe(true);
    // Both merging trains wait behind the north train in FIFO order.
    expect(eastFirstArrivalTick).toBeGreaterThan(northArrivalTick);
    expect(eastSecondArrivalTick).toBeGreaterThan(eastFirstArrivalTick);
    // The independent side line arrives while the junction trains are still sorting out.
    expect(sideArrivalTick).toBeLessThan(northArrivalTick);
    expect(sideWaitAlert).toBe(false);
    const queue = sim.liveFleetRuntime.railReservations;
    expect(queue?.table.trainCount ?? 0).toBe(0);
    expect(queue?.waitingCount ?? 0).toBe(0);
  });

  test('live trains reject reverse travel on a one-way rail edge and keep an independent branch moving', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 800_000;
    const base = findFreeRect(sim, 15, 13);
    flattenRect(sim, base, 15, 13, 2);
    const bx = base.x;
    const by = base.y;
    const trackY = by + 4;
    expect(buildRailLine(sim.state, { x: bx + 1, y: trackY }, { x: bx + 8, y: trackY }).ok).toBe(true);
    expect(buildRailLine(sim.state, { x: bx + 1, y: by + 9 }, { x: bx + 6, y: by + 9 }).ok).toBe(true);

    const westBuilt = buildRailStation(sim.state, {
      tile: { x: bx + 3, y: by + 3 },
      orientation: 2,
      bays: 1,
      name: 'One-way West',
    });
    const eastBuilt = buildRailStation(sim.state, {
      tile: { x: bx + 8, y: by + 3 },
      orientation: 2,
      bays: 1,
      name: 'One-way East',
    });
    const sideBuilt = buildRailStation(sim.state, {
      tile: { x: bx + 4, y: by + 8 },
      orientation: 2,
      bays: 1,
      name: 'One-way Side',
    });
    expect(westBuilt.ok).toBe(true);
    expect(eastBuilt.ok).toBe(true);
    expect(sideBuilt.ok).toBe(true);
    if (!westBuilt.station || !eastBuilt.station || !sideBuilt.station) {
      throw new Error('One-way stations were not built');
    }
    const westEntry = { x: westBuilt.station.entry.x, y: westBuilt.station.entry.y };
    const eastEntry = { x: eastBuilt.station.entry.x, y: eastBuilt.station.entry.y };
    const sideEntry = { x: sideBuilt.station.entry.x, y: sideBuilt.station.entry.y };

    const westRoute = addRoute(sim, 'One-way west route', 'train', [
      { stopId: westBuilt.station.id, tile: westBuilt.station.tile },
    ]);
    const eastRoute = addRoute(sim, 'One-way east route', 'train', [
      { stopId: eastBuilt.station.id, tile: eastBuilt.station.tile },
    ]);
    const sideRoute = addRoute(sim, 'One-way side route', 'train', [
      { stopId: sideBuilt.station.id, tile: sideBuilt.station.tile },
    ]);
    const reverseTrain = addTrain(sim, 'Reverse One-way Train', { x: bx + 8, y: trackY }, westRoute.id);
    const forwardTrain = addTrain(sim, 'Forward One-way Train', { x: bx + 1, y: trackY }, eastRoute.id);
    const sideTrain = addTrain(sim, 'Side One-way Train', { x: bx + 1, y: by + 9 }, sideRoute.id);

    // Explicit east-bound one-way rules on a plain two-way line, passed to findTrainPath.
    const eastRules = [];
    for (let x = bx + 1; x < bx + 8; x++) {
      eastRules.push({ from: { x, y: trackY }, to: { x: x + 1, y: trackY } });
    }
    sim.liveFleetRuntime.railOneWayEdges = eastRules;

    let forwardArrivalTick = -1;
    let sideArrivalTick = -1;
    for (let i = 0; i < 500 && (forwardArrivalTick < 0 || sideArrivalTick < 0); i++) {
      sim.tick();
      const tick = i + 1;
      if (forwardArrivalTick < 0 && forwardTrain.status === 'dwelling' && atEntry(forwardTrain, eastEntry)) {
        forwardArrivalTick = tick;
      }
      if (sideArrivalTick < 0 && sideTrain.status === 'dwelling' && atEntry(sideTrain, sideEntry)) {
        sideArrivalTick = tick;
      }
    }

    expect(forwardArrivalTick).toBeGreaterThanOrEqual(0);
    expect(sideArrivalTick).toBeGreaterThanOrEqual(0);
    expect(reverseTrain.tile).toEqual({ x: bx + 8, y: trackY });
    expect(reverseTrain.status).toBe('waitingForRoute');
    expect(reverseTrain.alert ?? '').toContain('No rail route');
    const queue = sim.liveFleetRuntime.railReservations;
    expect(queue).toBeDefined();
    if (!queue) return;
    expect(queue.table.reservationOf(reverseTrain.id)).toBeNull();
    expect(queue.table.tileCount).toBe(0);
  });

  test('a reservation waiter does not hold a signal-split block and merging trains pass the boundary', () => {
    const { sim, bx, by, west } = setupYJunction();
    // Two-way signal on the north arm facing south: the lone north tile is block 1 and the
    // signal tile, junction, east arm and west arm are block 2.
    expect(buildRailSignal(sim.state, bx + 7, by + 3, 'south', false).ok).toBe(true);
    const graph = getRailGraph(sim.state);
    expect(graph.blockAt(bx + 7, by + 2)).not.toBe(graph.blockAt(bx + 7, by + 3));
    expect(graph.blockAt(bx + 7, by + 3)).toBe(graph.blockAt(bx + 12, by + 7));

    const westRoute = addRoute(sim, 'Signal merge west', 'train', [{ stopId: west.id, tile: west.tile }]);
    const northTrain = addTrain(sim, 'Signal North Train', { x: bx + 7, y: by + 2 }, westRoute.id);
    const eastTrain = addTrain(sim, 'Signal East Train', { x: bx + 12, y: by + 7 }, westRoute.id);

    let northArrivalTick = -1;
    let eastArrivalTick = -1;
    let eastWaitAlert = false;
    let overlap = false;
    for (let i = 0; i < 900; i++) {
      sim.tick();
      const tick = i + 1;
      if ((eastTrain.alert ?? '').toLowerCase().includes('rail block')) eastWaitAlert = true;
      if (
        northTrain.status === 'driving' &&
        eastTrain.status === 'driving' &&
        northTrain.tile.x === eastTrain.tile.x &&
        northTrain.tile.y === eastTrain.tile.y
      ) {
        overlap = true;
      }
      if (northArrivalTick < 0 && northTrain.status === 'dwelling' && atEntry(northTrain, west.entry)) {
        northArrivalTick = tick;
      }
      if (eastArrivalTick < 0 && eastTrain.status === 'dwelling' && atEntry(eastTrain, west.entry)) {
        eastArrivalTick = tick;
      }
      if (northArrivalTick >= 0 && eastArrivalTick >= 0) break;
    }

    expect(northArrivalTick).toBeGreaterThanOrEqual(0);
    expect(eastArrivalTick).toBeGreaterThanOrEqual(0);
    expect(eastWaitAlert).toBe(true);
    expect(overlap).toBe(false);
    // The waiting east train never held block 2, so the north train crossed the boundary
    // and released the junction before the east train continued in order.
    expect(northArrivalTick).toBeLessThan(eastArrivalTick);
    const queue = sim.liveFleetRuntime.railReservations;
    expect(queue?.table.trainCount ?? 0).toBe(0);
    expect(queue?.waitingCount ?? 0).toBe(0);
  });

  test('an existing leg rejects an edge removed by a one-way signal and replans instead of crossing it', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const base = findFreeRect(sim, 10, 9);
    flattenRect(sim, base, 10, 9, 2);
    const bx = base.x;
    const by = base.y;
    const corner = { x: bx + 4, y: by + 4 };
    // Corner track: west arm x=bx+1..bx+4 on y=by+4 and north arm x=bx+4 on y=by+1..by+3.
    expect(buildRailLine(sim.state, { x: bx + 1, y: by + 4 }, corner).ok).toBe(true);
    expect(buildRailLine(sim.state, { x: bx + 4, y: by + 1 }, { x: bx + 4, y: by + 3 }).ok).toBe(true);
    const built = buildRailStation(sim.state, {
      tile: { x: bx + 3, y: by + 2 },
      orientation: 1,
      bays: 1,
      name: 'North Corner Station',
    });
    expect(built.ok).toBe(true);
    if (!built.station) throw new Error('Corner station was not built');
    const entry = { x: built.station.entry.x, y: built.station.entry.y };
    expect(entry).toEqual({ x: bx + 4, y: by + 3 });
    const route = addRoute(sim, 'Corner to north', 'train', [
      { stopId: built.station.id, tile: built.station.tile },
    ]);
    const train = addTrain(sim, 'Corner Train', { x: bx + 1, y: by + 4 }, route.id);

    sim.tick();
    expect(train.status).toBe('driving');
    expect(train.path.map(tileKey)).toEqual(['1,4', '2,4', '3,4', '4,4', '4,3'].map((key) => {
      const [dx, dy] = key.split(',').map(Number);
      return `${bx + dx},${by + dy}`;
    }));
    expect(sim.liveFleetRuntime.railReservations?.table.reservationOf(train.id)).not.toBeNull();

    // Plan the corner leg first, then place a one-way signal on the corner facing north. The
    // graph now removes travel west -> corner and keeps only corner -> north.
    expect(buildRailSignal(sim.state, corner.x, corner.y, 'north', true).ok).toBe(true);
    const signalGraph = getRailGraph(sim.state);
    expect(signalGraph.edgeBetween(corner.y * sim.size + corner.x - 1, corner.y * sim.size + corner.x)).toBeNull();
    expect(signalGraph.edgeBetween(corner.y * sim.size + corner.x, (corner.y - 1) * sim.size + corner.x)).not.toBeNull();

    // The drive check rejects the removed step even before the next tick replans.
    const handler = DEFAULT_MOVEMENT_HANDLERS.train;
    expect(handler).toBeDefined();
    if (!handler) return;
    const stop = {
      id: built.station.id,
      kind: 'rail_station' as const,
      tile: { x: built.station.tile.x, y: built.station.tile.y },
      entryTile: entry,
      active: true,
    };
    const runtime = sim.liveFleetRuntime;
    const world = {
      mapSize: sim.size,
      roads: sim.state.roads,
      version: sim.state.rail?.graphVersion ?? 0,
      data: { state: sim.state, rail: runtime },
    };
    const probe = { ...train, tile: { x: bx + 3, y: by + 4 }, pathIndex: 2, progress: 0.99 };
    expect(() =>
      handler.drive({
        vehicle: probe,
        order: route.orders[0]!,
        stop,
        route,
        world,
        ticksPerSecond: 10,
      }),
    ).toThrow(/closed/);

    // The next tick sees the rail version change, isPathUsable rejects the dead edge and the
    // train replans to a waiting alert instead of crossing onto the north arm.
    for (let i = 0; i < 80; i++) sim.tick();
    expect(train.tile.y).toBe(by + 4);
    expect(atEntry(train, entry)).toBe(false);
    expect(train.status).toBe('waitingForRoute');
    expect(train.alert ?? '').toContain('No rail route');
    expect(sim.liveFleetRuntime.railReservations?.table.reservationOf(train.id)).toBeNull();
  });
});
