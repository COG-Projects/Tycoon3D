import { describe, expect, test } from 'bun:test';
import { AIRPORT_KIND_DEFS, buildAirport } from '../../src/sim/air/airports';
import { ledgerTotals, validateLedger } from '../../src/sim/economy/ledger';
import { fleetVehicleRunningCostPerDay } from '../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../src/sim/fleet/types';
import { buildRailLine, getRailGraph } from '../../src/sim/rail/graph';
import { buildRailStation } from '../../src/sim/rail/stations';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { detectStopQueueDeadlocks, readStopQueue } from '../../src/sim/roads/queues';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, TileCoord } from '../../src/sim/types';
import { buildDock, DOCK_KIND_DEFS, quoteDockPlacement } from '../../src/sim/water/docks';
import { SETTINGS } from '../../src/data/settings';

// QA-052 mixed-fleet real-handler soak.
//
// One game year (365 days, 7300 ticks) of the live Simulation loop with 105 mixed vehicles
// (70 trucks, 5 trains, 15 planes, 15 boats) on real built infrastructure:
// - trucks drive the road network (createTruckMovementHandler + road pathfinding);
// - trains drive the rail graph with block occupancy and the rail path cache (FLT-036);
// - boats path over the water depth graph, planes fly direct lines with range checks;
// - every stop uses the live bay queue (FLT-037), live hub/stop service, loading time and
//   payment, plus the daily running cost, wear and reliability cycle.
//
// Cargo supply is seeded as public lots at each mode source stop in the live transfer world,
// and each vehicle route loads at its source and sells at its sink. The test fails on a
// silent stuck vehicle (no progress without a live dwell, bay or rail-block wait), a stop
// queue deadlock, a vehicle that never delivers, or a ledger/cash mismatch. The report lists
// results per mode.

const SEED = 31337;
const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const TICKS_PER_YEAR = 365 * TICKS_PER_DAY;
const OPENING_CASH = 500_000;
const CARGO_ID = 'grain';
const SUPPLY_UNITS = 5_000_000;

const TRUCK_COUNT = 70;
const TRAIN_COUNT = 5;
const PLANE_COUNT = 15;
const BOAT_COUNT = 15;
const TOTAL_VEHICLES = TRUCK_COUNT + TRAIN_COUNT + PLANE_COUNT + BOAT_COUNT;

// How often the soak checks stop queues for deadlocks (once per game day).
const CHECK_INTERVAL_TICKS = TICKS_PER_DAY;
// A silent vehicle may not sit without movement or service for 30 game days. Announced waits
// (stop bay queue, rail block, dwell or breakdown hold) do not count as silent stall.
const MAX_SILENT_STALL_TICKS = 30 * TICKS_PER_DAY;

const TRANSPORTS: readonly TransportKind[] = ['truck', 'train', 'plane', 'boat'];
const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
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

function rectIsFree(
  sim: Simulation,
  x: number,
  y: number,
  width: number,
  height: number,
  reserved: Set<number>,
  avoidIndustry: boolean,
): boolean {
  const size = sim.size;
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const tx = x + dx;
      const ty = y + dy;
      if (tx < 0 || ty < 0 || tx >= size || ty >= size) return false;
      if (reserved.has(ty * size + tx)) return false;
      if (!isFreeLand(sim, tx, ty)) return false;
      if (avoidIndustry && sim.adjacentIndustry(tx, ty)) return false;
    }
  }
  return true;
}

function findFreeRect(
  sim: Simulation,
  width: number,
  height: number,
  reserved: Set<number>,
  avoidIndustry: boolean,
): TileCoord {
  const size = sim.size;
  for (let y = 3; y <= size - height - 3; y++) {
    for (let x = 3; x <= size - width - 3; x++) {
      if (rectIsFree(sim, x, y, width, height, reserved, avoidIndustry)) return { x, y };
    }
  }
  throw new Error(`No free ${width}x${height} rectangle found`);
}

function reserveRect(sim: Simulation, tile: TileCoord, width: number, height: number, reserved: Set<number>): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) reserved.add((tile.y + dy) * sim.size + tile.x + dx);
  }
}

function flattenRect(sim: Simulation, tile: TileCoord, width: number, height: number, value = 2): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      sim.state.heights[sim.index(tile.x + dx, tile.y + dy)] = value;
    }
  }
}

function findAirportPair(sim: Simulation, reserved: Set<number>): [TileCoord, TileCoord] {
  const size = sim.size;
  const candidates: TileCoord[] = [];
  for (let y = 3; y <= size - 6 && candidates.length < 800; y++) {
    for (let x = 3; x <= size - 6 && candidates.length < 800; x++) {
      if (rectIsFree(sim, x, y, 3, 3, reserved, false)) candidates.push({ x, y });
    }
  }
  for (const source of candidates) {
    for (const sink of candidates) {
      const dx = source.x - sink.x;
      const dy = source.y - sink.y;
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance < 14 || distance > 24) continue;
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) continue;
      return [source, sink];
    }
  }
  throw new Error('No airstrip pair found at 14-24 tiles distance');
}

function makeOrder(sim: Simulation, stopId: number, tile: TileCoord, load: RouteOrder['load']): RouteOrder {
  return {
    id: sim.state.nextId++,
    stopId: stopId as RouteOrder['stopId'],
    tile: { x: tile.x, y: tile.y },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

function addRoute(
  sim: Simulation,
  name: string,
  transport: TransportKind,
  sourceId: number,
  sourceTile: TileCoord,
  sinkId: number,
  sinkTile: TileCoord,
): Route {
  const route: Route = {
    id: sim.state.nextId++,
    name,
    transport,
    orders: [
      makeOrder(sim, sourceId, sourceTile, 'load'),
      makeOrder(sim, sinkId, sinkTile, 'noLoad'),
    ],
    groupId: null,
  };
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
    routeId: number;
    units?: { typeId: string }[];
  },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: input.transport,
      typeId: input.typeId,
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId,
      currentOrder: 0,
      status: 'idle',
      units: input.units,
    },
    () => sim.state.nextId++,
  );
}

function vehicleCargoAmount(vehicle: VehicleState): number {
  let total = 0;
  for (const unit of vehicle.units) total += unit.cargo?.amount ?? 0;
  return total;
}

function waterDistanceField(sim: Simulation, start: TileCoord): Int32Array {
  const size = sim.size;
  const distances = new Int32Array(size * size).fill(-1);
  if (!sim.inBounds(start.x, start.y) || sim.state.heights[start.y * size + start.x] > 0) return distances;
  const startIndex = start.y * size + start.x;
  const queue: number[] = [startIndex];
  distances[startIndex] = 0;
  let head = 0;
  while (head < queue.length) {
    const index = queue[head++]!;
    const distance = distances[index]!;
    const x = index % size;
    const y = Math.floor(index / size);
    for (const [dx, dy] of DIRS) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const nextIndex = ny * size + nx;
      if (sim.state.heights[nextIndex] > 0 || distances[nextIndex] >= 0) continue;
      distances[nextIndex] = distance + 1;
      queue.push(nextIndex);
    }
  }
  return distances;
}

interface ModeResult {
  transport: TransportKind;
  vehicles: number;
  deliveries: number;
  deliveredUnits: number;
  income: number;
  runningCost: number;
  net: number;
  maxSilentStallTicks: number;
}

interface VehicleTracker {
  vehicle: VehicleState;
  transport: TransportKind;
  tileKey: string;
  status: string;
  order: number;
  trips: number;
  cargo: number;
  progress: number;
  silentTicks: number;
  maxSilentTicks: number;
  deliveredUnits: number;
}

interface MixedSoakResult {
  state: GameState;
  vehicles: VehicleState[];
  modes: Record<TransportKind, ModeResult>;
  ledger: ReturnType<typeof ledgerTotals>;
  openingCash: number;
  closingCash: number;
  runningCosts: number;
  deadlockChecks: number;
  maxQueueEntries: number;
  report: string;
}

function formatModeLine(mode: ModeResult): string {
  return (
    `  ${mode.transport}: ${mode.vehicles} vehicles, ${mode.deliveries} deliveries, ` +
    `${mode.deliveredUnits} units, income $${mode.income.toFixed(2)}, ` +
    `running cost $${mode.runningCost.toFixed(2)}, net $${mode.net.toFixed(2)}, ` +
    `max silent stall ${mode.maxSilentStallTicks} ticks`
  );
}

function runMixedSoak(): MixedSoakResult {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 1_000_000_000;

  const reserved = new Set<number>();
  const allocated: VehicleState[] = [];

  // --- Trucks: a two-lane road line with a source and a sink truck stop. ---
  const truckRect = findFreeRect(sim, 24, 5, reserved, true);
  reserveRect(sim, truckRect, 24, 5, reserved);
  flattenRect(sim, truckRect, 24, 5, 2);
  const truckRoadY = truckRect.y + 1;
  for (let x = truckRect.x + 1; x <= truckRect.x + 22; x++) {
    const built = sim.buildRoad(x, truckRoadY);
    if (!built.ok) throw new Error(`Truck road failed at (${x},${truckRoadY}): ${built.error}`);
  }
  const truckSourceBuilt = sim.buildStation(truckRect.x + 2, truckRoadY + 1, 0);
  const truckSinkBuilt = sim.buildStation(truckRect.x + 20, truckRoadY + 1, 0);
  if (!truckSourceBuilt.ok || !truckSinkBuilt.ok) {
    throw new Error(`Truck stop build failed: ${truckSourceBuilt.error ?? truckSinkBuilt.error ?? 'unknown'}`);
  }
  const truckSource = sim.stationAt(truckRect.x + 2, truckRoadY + 1);
  const truckSink = sim.stationAt(truckRect.x + 20, truckRoadY + 1);
  if (!truckSource || !truckSink) throw new Error('Truck stops were not found');
  if (truckSource.industryId !== null || truckSink.industryId !== null) {
    throw new Error('Truck stops unexpectedly linked to an industry');
  }
  const truckRoute = addRoute(
    sim,
    'Soak truck line',
    'truck',
    truckSource.id,
    truckSource.tile,
    truckSink.id,
    truckSink.tile,
  );
  for (let index = 0; index < TRUCK_COUNT; index++) {
    const startX = truckRect.x + 1 + ((index * 7) % 22);
    allocated.push(
      addFleetVehicle(sim, {
        name: `Soak Truck ${index + 1}`,
        transport: 'truck',
        typeId: 'small_truck',
        tile: { x: startX, y: truckRoadY },
        routeId: truckRoute.id,
      }),
    );
  }

  // --- Trains: one private single-track rail line per train. RD-034 tile reservations and
  // automatic block occupancy hold a train at the first tile reserved or occupied by another
  // train, so opposed trains scattered on one shared single track would block each other
  // forever. Each soak train gets its own short line with a source and a sink station, which
  // still exercises the live rail handler, path cache, reservations and block occupancy. ---
  const railSourceIds: number[] = [];
  const TRAIN_LINE_WIDTH = 12;
  const TRAIN_LINE_HEIGHT = 4;
  for (let index = 0; index < TRAIN_COUNT; index++) {
    const railRect = findFreeRect(sim, TRAIN_LINE_WIDTH, TRAIN_LINE_HEIGHT, reserved, false);
    reserveRect(sim, railRect, TRAIN_LINE_WIDTH, TRAIN_LINE_HEIGHT, reserved);
    flattenRect(sim, railRect, TRAIN_LINE_WIDTH, TRAIN_LINE_HEIGHT, 2);
    const railTrackY = railRect.y + 2;
    const railTrackStart = railRect.x + 1;
    const railTrackEnd = railRect.x + 9;
    const railLine = buildRailLine(
      sim.state,
      { x: railTrackStart, y: railTrackY },
      { x: railTrackEnd, y: railTrackY },
    );
    if (!railLine.ok) throw new Error(`Rail line ${index + 1} failed: ${railLine.error}`);
    const railStationY = railRect.y + 1;
    const railSourceBuilt = buildRailStation(sim.state, {
      tile: { x: railRect.x + 3, y: railStationY },
      orientation: 2,
      bays: 1,
      name: `Soak Rail Source ${index + 1}`,
    });
    const railSinkBuilt = buildRailStation(sim.state, {
      tile: { x: railRect.x + 7, y: railStationY },
      orientation: 2,
      bays: 1,
      name: `Soak Rail Sink ${index + 1}`,
    });
    if (!railSourceBuilt.ok || !railSourceBuilt.station || !railSinkBuilt.ok || !railSinkBuilt.station) {
      throw new Error(
        `Rail station build ${index + 1} failed: ${railSourceBuilt.error ?? railSinkBuilt.error ?? 'unknown'}`,
      );
    }
    const railSource = railSourceBuilt.station;
    const railSink = railSinkBuilt.station;
    railSourceIds.push(railSource.id);
    const railRoute = addRoute(
      sim,
      `Soak rail line ${index + 1}`,
      'train',
      railSource.id,
      railSource.tile,
      railSink.id,
      railSink.tile,
    );
    allocated.push(
      addFleetVehicle(sim, {
        name: `Soak Train ${index + 1}`,
        transport: 'train',
        typeId: 'yard_shunter',
        tile: { x: railRect.x + 5, y: railTrackY },
        routeId: railRoute.id,
        units: [{ typeId: 'yard_shunter' }, { typeId: 'open_wagon' }],
      }),
    );
  }

  // --- Planes: two airstrips in direct flight range. ---
  const [planeSourceAnchor, planeSinkAnchor] = findAirportPair(sim, reserved);
  reserveRect(sim, planeSourceAnchor, 3, 3, reserved);
  reserveRect(sim, planeSinkAnchor, 3, 3, reserved);
  flattenRect(sim, planeSourceAnchor, 3, 3, 2);
  flattenRect(sim, planeSinkAnchor, 3, 3, 2);
  const planeSourceBuilt = buildAirport(sim.state, 'airstrip', planeSourceAnchor, {
    name: 'Soak Air Source',
  });
  const planeSinkBuilt = buildAirport(sim.state, 'airstrip', planeSinkAnchor, {
    name: 'Soak Air Sink',
  });
  if (!planeSourceBuilt.ok || !planeSourceBuilt.airport || !planeSinkBuilt.ok || !planeSinkBuilt.airport) {
    throw new Error(`Airstrip build failed: ${planeSourceBuilt.error ?? planeSinkBuilt.error ?? 'unknown'}`);
  }
  if (AIRPORT_KIND_DEFS.airstrip.bays < 1) throw new Error('Airstrips must have a bay');
  const planeSource = planeSourceBuilt.airport;
  const planeSink = planeSinkBuilt.airport;
  const planeRoute = addRoute(
    sim,
    'Soak air link',
    'plane',
    planeSource.id,
    planeSource.tile,
    planeSink.id,
    planeSink.tile,
  );
  for (let index = 0; index < PLANE_COUNT; index++) {
    allocated.push(
      addFleetVehicle(sim, {
        name: `Soak Plane ${index + 1}`,
        transport: 'plane',
        typeId: 'sky_hopper',
        tile: { x: planeSource.tile.x, y: planeSource.tile.y },
        routeId: planeRoute.id,
      }),
    );
  }

  // --- Boats: two river docks on the same connected water body. ---
  const size = sim.size;
  const isWaterIndex = (index: number): boolean => sim.state.heights[index] <= 0;
  interface DockCandidate {
    tile: TileCoord;
    water: TileCoord;
  }
  const dockCandidates: DockCandidate[] = [];
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      if (reserved.has(y * size + x) || !isFreeLand(sim, x, y)) continue;
      for (const [dx, dy] of DIRS) {
        const nx = x + dx;
        const ny = y + dy;
        if (!sim.inBounds(nx, ny)) continue;
        if (isWaterIndex(ny * size + nx)) {
          dockCandidates.push({ tile: { x, y }, water: { x: nx, y: ny } });
          break;
        }
      }
    }
  }
  let boatSourceBuilt: ReturnType<typeof buildDock> | null = null;
  let boatSourceCandidate: DockCandidate | null = null;
  for (const candidate of dockCandidates) {
    const quote = quoteDockPlacement(sim.state, 'river_dock', candidate.tile);
    if (!quote.ok) continue;
    const built = buildDock(sim.state, 'river_dock', candidate.tile, { name: 'Soak Sea Source' });
    if (!built.ok || !built.dock) continue;
    boatSourceBuilt = built;
    boatSourceCandidate = candidate;
    reserved.add(candidate.tile.y * size + candidate.tile.x);
    break;
  }
  if (!boatSourceBuilt?.dock || !boatSourceCandidate) throw new Error('No river dock source found');
  const boatSource = boatSourceBuilt.dock;
  if (DOCK_KIND_DEFS.river_dock.role !== 'stop') throw new Error('River docks must be stops');
  const waterDistances = waterDistanceField(sim, boatSource.entry);
  let boatSink: NonNullable<ReturnType<typeof buildDock>['dock']> | null = null;
  for (const candidate of dockCandidates) {
    if (candidate.tile.x === boatSourceCandidate.tile.x && candidate.tile.y === boatSourceCandidate.tile.y) {
      continue;
    }
    if (reserved.has(candidate.tile.y * size + candidate.tile.x)) continue;
    let waterDistance = -1;
    for (const [dx, dy] of DIRS) {
      const nx = candidate.tile.x + dx;
      const ny = candidate.tile.y + dy;
      if (!sim.inBounds(nx, ny)) continue;
      const distance = waterDistances[ny * size + nx] ?? -1;
      if (distance >= 14 && distance <= 35) {
        waterDistance = distance;
        break;
      }
    }
    if (waterDistance < 0) continue;
    const quote = quoteDockPlacement(sim.state, 'river_dock', candidate.tile);
    if (!quote.ok || !quote.entry) continue;
    const entryDistance = waterDistances[quote.entry.y * size + quote.entry.x] ?? -1;
    if (entryDistance < 14 || entryDistance > 35) continue;
    const built = buildDock(sim.state, 'river_dock', candidate.tile, { name: 'Soak Sea Sink' });
    if (!built.ok || !built.dock) continue;
    boatSink = built.dock;
    reserved.add(candidate.tile.y * size + candidate.tile.x);
    break;
  }
  if (!boatSink) throw new Error('No connected river dock sink found');
  const boatRoute = addRoute(
    sim,
    'Soak sea lane',
    'boat',
    boatSource.id,
    boatSource.tile,
    boatSink.id,
    boatSink.tile,
  );
  for (let index = 0; index < BOAT_COUNT; index++) {
    allocated.push(
      addFleetVehicle(sim, {
        name: `Soak Boat ${index + 1}`,
        transport: 'boat',
        typeId: 'river_barge',
        tile: { x: boatSource.entry.x, y: boatSource.entry.y },
        routeId: boatRoute.id,
      }),
    );
  }

  // Opening cash is measured after construction. Public supply lots at each mode source
  // stop keep the cargo flowing for the full year.
  sim.state.money = OPENING_CASH;
  sim.state.ledger = [];
  const openingCash = sim.state.money;
  const runtime = sim.liveFleetRuntime;
  const sourceStopIds = [truckSource.id, ...railSourceIds, planeSource.id, boatSource.id];
  for (const stopId of sourceStopIds) {
    runtime.transferWorld.lots.push({
      id: runtime.transferWorld.nextLotId++,
      cargoId: CARGO_ID,
      amount: SUPPLY_UNITS,
      ageTicks: 0,
      sourceId: null,
      stopId,
      ownerCompanyId: null,
    });
  }

  // Rail block lookup from the built rail graph (the rail version never changes in the soak).
  const railGraph = getRailGraph(sim.state);
  const railBlockByTile = new Map<number, number>();
  for (const tile of railGraph.tiles) {
    railBlockByTile.set(tile.y * size + tile.x, tile.blockId);
  }

  const allowedWait = (vehicle: VehicleState): boolean => {
    if (vehicle.status === 'dwelling' && (vehicle.dwellTicks > 0 || vehicle.dwellReason === 'fullLoad')) {
      return true;
    }
    if (vehicle.transport !== 'train' || vehicle.status !== 'driving') return false;
    // RD-034: a train waiting in the rail reservation queue, behind another waiter, or for a
    // tile another driving train occupies has an announced rail wait. The breakdown alert
    // stays on the vehicle and masks the wait text, so check the live rail state directly.
    const railQueue = runtime.railReservations;
    if (railQueue && railQueue.positionOf(vehicle.id) >= 0) return true;
    if ((vehicle.alert ?? '').startsWith('Waiting for rail')) return true;
    const blocks = new Set<number>();
    const here = railBlockByTile.get(vehicle.tile.y * size + vehicle.tile.x);
    if (here !== undefined) blocks.add(here);
    const next = vehicle.path?.[vehicle.pathIndex + 1];
    if (next) {
      const nextBlock = railBlockByTile.get(next.y * size + next.x);
      if (nextBlock !== undefined) blocks.add(nextBlock);
      const reserved = railQueue?.table.holderAt(next.x, next.y) ?? null;
      if (reserved !== null && reserved !== vehicle.id) return true;
      const occupied = allocated.some(
        (entry) =>
          entry.id !== vehicle.id &&
          entry.transport === 'train' &&
          entry.status === 'driving' &&
          entry.tile.x === next.x &&
          entry.tile.y === next.y,
      );
      if (occupied) return true;
    }
    for (const blockId of blocks) {
      const holder = runtime.railBlocks.holder(blockId);
      if (holder !== null && holder !== vehicle.id) return true;
    }
    return false;
  };

  const trackers: VehicleTracker[] = allocated.map((vehicle) => ({
    vehicle,
    transport: vehicle.transport,
    tileKey: `${vehicle.tile.x},${vehicle.tile.y}`,
    status: vehicle.status,
    order: vehicle.currentOrder,
    trips: vehicle.trips,
    cargo: vehicleCargoAmount(vehicle),
    progress: vehicle.progress,
    silentTicks: 0,
    maxSilentTicks: 0,
    deliveredUnits: 0,
  }));

  let deadlockChecks = 0;
  let maxQueueEntries = 0;

  for (let tick = 0; tick < TICKS_PER_YEAR; tick++) {
    sim.tick();
    const tickNumber = tick + 1;

    for (const tracker of trackers) {
      const vehicle = tracker.vehicle;
      const cargo = vehicleCargoAmount(vehicle);
      const tileKey = `${vehicle.tile.x},${vehicle.tile.y}`;
      const changed =
        tileKey !== tracker.tileKey ||
        vehicle.status !== tracker.status ||
        vehicle.currentOrder !== tracker.order ||
        vehicle.trips !== tracker.trips ||
        cargo !== tracker.cargo;
      const moved = vehicle.progress !== tracker.progress;
      if (vehicle.trips > tracker.trips) tracker.deliveredUnits += tracker.cargo;

      if (changed || moved || allowedWait(vehicle)) tracker.silentTicks = 0;
      else tracker.silentTicks += 1;
      if (tracker.silentTicks > tracker.maxSilentTicks) tracker.maxSilentTicks = tracker.silentTicks;
      if (tracker.silentTicks > MAX_SILENT_STALL_TICKS) {
        const queuePosition = runtime.railReservations?.positionOf(vehicle.id) ?? -1;
        const reservation = runtime.railReservations?.table.reservationOf(vehicle.id) ?? null;
        throw new Error(
          `Silent stuck vehicle ${vehicle.id} (${vehicle.name}, ${vehicle.transport}) at tick ${tickNumber}: ` +
            `tile (${vehicle.tile.x},${vehicle.tile.y}), status ${vehicle.status}, order ${vehicle.currentOrder}, ` +
            `alert "${vehicle.alert ?? ''}", trips ${vehicle.trips}, path ${vehicle.path?.length ?? 0}@${vehicle.pathIndex}, ` +
            `progress ${vehicle.progress}, dwell ${vehicle.dwellTicks}/${vehicle.dwellReason}, ` +
            `rail queue position ${queuePosition}, reservation tiles ${reservation?.tiles?.length ?? 0}.`,
        );
      }

      tracker.tileKey = tileKey;
      tracker.status = vehicle.status;
      tracker.order = vehicle.currentOrder;
      tracker.trips = vehicle.trips;
      tracker.cargo = cargo;
      tracker.progress = vehicle.progress;
    }

    if (tickNumber % CHECK_INTERVAL_TICKS === 0) {
      const deadlock = detectStopQueueDeadlocks(sim.state);
      deadlockChecks += 1;
      if (deadlock.deadlocked) {
        throw new Error(
          `Stop queue deadlock at tick ${tickNumber}: vehicles ${deadlock.vehicleIds.join(', ')} ` +
            `at stops ${deadlock.stopIds.join(', ')}.`,
        );
      }
      const queue = readStopQueue(sim.state);
      const entries = queue?.entries.length ?? 0;
      if (entries > maxQueueEntries) maxQueueEntries = entries;
      if (entries > TOTAL_VEHICLES) {
        throw new Error(`Unbounded stop queue at tick ${tickNumber}: ${entries} entries for ${TOTAL_VEHICLES} vehicles.`);
      }
    }
  }

  // Per-mode results.
  const byMode: Record<TransportKind, VehicleTracker[]> = { truck: [], train: [], plane: [], boat: [] };
  for (const tracker of trackers) byMode[tracker.transport].push(tracker);
  const modes = {} as Record<TransportKind, ModeResult>;
  for (const transport of TRANSPORTS) {
    const list = byMode[transport];
    const deliveries = list.reduce((sum, entry) => sum + entry.vehicle.trips, 0);
    const deliveredUnits = list.reduce((sum, entry) => sum + entry.deliveredUnits, 0);
    const income = roundCents(list.reduce((sum, entry) => sum + entry.vehicle.incomeTotal, 0));
    const runningCost = roundCents(list.reduce((sum, entry) => sum + entry.vehicle.runningCostTotal, 0));
    modes[transport] = {
      transport,
      vehicles: list.length,
      deliveries,
      deliveredUnits,
      income,
      runningCost,
      net: roundCents(income - runningCost),
      maxSilentStallTicks: list.reduce((max, entry) => Math.max(max, entry.maxSilentTicks), 0),
    };
  }

  const ledger = ledgerTotals(sim.state.ledger);
  const runningCosts = roundCents(trackers.reduce((sum, entry) => sum + entry.vehicle.runningCostTotal, 0));
  const reportLines = [
    `QA-052 mixed real-handler soak report: ${TOTAL_VEHICLES} vehicles over ${TICKS_PER_YEAR} ticks (1 game year)`,
    ...TRANSPORTS.map((transport) => formatModeLine(modes[transport])),
    `  ledger: ${ledger.count} entries, income $${ledger.income.toFixed(2)}, expenses $${ledger.expenses.toFixed(2)}, ` +
      `net $${ledger.net.toFixed(2)}; running costs $${runningCosts.toFixed(2)}; ` +
      `cash $${openingCash.toFixed(2)} -> $${roundCents(sim.state.money).toFixed(2)}; ` +
      `deadlock checks ${deadlockChecks}; max queue entries ${maxQueueEntries}`,
  ];

  return {
    state: sim.state,
    vehicles: allocated,
    modes,
    ledger,
    openingCash,
    closingCash: roundCents(sim.state.money),
    runningCosts,
    deadlockChecks,
    maxQueueEntries,
    report: reportLines.join('\n'),
  };
}

describe('QA-052 mixed-fleet real-handler soak', () => {
  test('105 mixed vehicles run one game year on the live real-handler loop without silent stuck vehicles or deadlock and reconcile cash with the ledger', () => {
    const result = runMixedSoak();
    const state = result.state;
    expect(state.day).toBe(365);
    expect(result.vehicles.length).toBe(TOTAL_VEHICLES);
    expect(result.deadlockChecks).toBe(Math.ceil(TICKS_PER_YEAR / CHECK_INTERVAL_TICKS));
    expect(result.maxQueueEntries).toBeLessThanOrEqual(TOTAL_VEHICLES);

    const counts: Record<TransportKind, number> = {
      truck: TRUCK_COUNT,
      train: TRAIN_COUNT,
      plane: PLANE_COUNT,
      boat: BOAT_COUNT,
    };
    let totalDeliveries = 0;
    let totalIncome = 0;
    let totalRunningCosts = 0;
    for (const transport of TRANSPORTS) {
      const mode = result.modes[transport];
      expect(mode.vehicles, `${transport} vehicles`).toBe(counts[transport]);
      expect(mode.deliveries, `${transport} deliveries`).toBeGreaterThan(0);
      expect(mode.deliveredUnits, `${transport} units`).toBeGreaterThan(0);
      expect(mode.income, `${transport} income`).toBeGreaterThan(0);
      expect(mode.runningCost, `${transport} running cost`).toBeGreaterThan(0);
      expect(mode.net, `${transport} net`).toBeGreaterThan(0);
      expect(mode.maxSilentStallTicks, `${transport} silent stall`).toBeLessThanOrEqual(
        MAX_SILENT_STALL_TICKS,
      );
      totalDeliveries += mode.deliveries;
      totalIncome += mode.income;
      totalRunningCosts += mode.runningCost;
    }
    expect(totalDeliveries).toBeGreaterThan(TOTAL_VEHICLES * 5);

    // Every vehicle must have delivered at least one paid trip; a zero-trip vehicle is a
    // quiet failure even if it never trips the silent-stall timer between states.
    let totalUnits = 0;
    for (const vehicle of result.vehicles) {
      expect(vehicle.trips, `${vehicle.name} trips`).toBeGreaterThan(0);
      expect(vehicle.incomeTotal, `${vehicle.name} income`).toBeGreaterThan(0);
      expect(vehicle.status, `${vehicle.name} sold`).not.toBe('sold');
    }
    for (const transport of TRANSPORTS) totalUnits += result.modes[transport].deliveredUnits;
    expect(totalUnits).toBeGreaterThan(0);

    // Ledger integrity: every paid trip has one delivery entry against its vehicle and each
    // of the 365 day rollovers books one road upkeep entry (ECO-025). Running costs are
    // charged at day rollover on cash and per-vehicle totals but are not ledger entries, so
    // cash reconciles as opening + ledger net - running costs.
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    const ledger = result.ledger;
    const upkeepLines = state.ledger.filter((entry) => entry.category === 'maintenance');
    const upkeep = roundCents(-upkeepLines.reduce((sum, entry) => sum + entry.amount, 0));
    expect(upkeepLines.length).toBe(365);
    expect(upkeepLines.every((entry) => entry.refId === null && entry.amount < 0)).toBe(true);
    expect(upkeepLines.map((entry) => entry.day)).toEqual(Array.from({ length: 365 }, (_, i) => i + 1));
    expect(upkeep).toBe(calculateRoadUpkeepCost(getRoadSurfaceCounts(state), 365));
    expect(upkeep).toBeGreaterThan(0);
    expect(ledger.count).toBe(totalDeliveries + upkeepLines.length);
    expect(roundCents(ledger.expenses)).toBe(upkeep);
    expect(ledger.net).toBe(roundCents(ledger.income - ledger.expenses));
    expect(ledger.income).toBe(roundCents(totalIncome));
    expect(result.runningCosts).toBe(roundCents(totalRunningCosts));
    expect(roundCents(result.closingCash)).toBe(
      roundCents(result.openingCash + ledger.net - result.runningCosts),
    );
    expect(ledger.income).toBeGreaterThan(result.runningCosts);
    expect(roundCents(state.money)).toBe(result.closingCash);

    // Every delivery ledger entry matches its own vehicle income and running cost totals.
    const ledgerByVehicle = new Map<number, number>();
    for (const entry of state.ledger) {
      if (entry.category === 'maintenance') {
        expect(entry.amount).toBeLessThan(0);
        continue;
      }
      expect(entry.category).toBe('delivery');
      expect(entry.amount).toBeGreaterThan(0);
      if (entry.refId === null) throw new Error('Delivery ledger entry has no vehicle refId');
      ledgerByVehicle.set(entry.refId, roundCents((ledgerByVehicle.get(entry.refId) ?? 0) + entry.amount));
    }
    for (const vehicle of result.vehicles) {
      expect(ledgerByVehicle.get(vehicle.id), `${vehicle.name} ledger income`).toBe(
        roundCents(vehicle.incomeTotal),
      );
      expect(roundCents(vehicle.runningCostTotal), `${vehicle.name} running cost`).toBe(
        roundCents(fleetVehicleRunningCostPerDay(vehicle) * 365),
      );
    }

    // The report lists results for every mode.
    for (const transport of TRANSPORTS) {
      expect(result.report).toContain(`  ${transport}: ${counts[transport]} vehicles, ${result.modes[transport].deliveries} deliveries`);
    }
    expect(result.report).toContain('1 game year');
    console.log(result.report);
  }, 180_000);
});
