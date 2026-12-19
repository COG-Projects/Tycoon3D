import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import {
  ledgerTotals,
  reconcileCash,
  recordDeliveryIncome,
  recordRunningCost,
  validateLedger,
  type LedgerTotals,
} from '../../src/sim/economy/ledger';
import {
  createGroup,
  getGroupRoutes,
  getGroupTransportKinds,
  getGroupVehicles,
} from '../../src/sim/fleet/groups';
import { executeOrderService, type StopGoods } from '../../src/sim/fleet/orders';
import { addVehicle, createFleetState } from '../../src/sim/fleet/state';
import {
  createMachineStore,
  tickFleet,
  type DriveRequest,
  type DriveResult,
  type MovementHandler,
  type PlanLegRequest,
  type PlanLegResult,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopArrivalOutcome,
  type StopArrivalRequest,
  type StopDwellOutcome,
  type StopDwellRequest,
  type StopInfo,
  type StopService,
} from '../../src/sim/fleet/stateMachine';
import { listFleetAlerts } from '../../src/sim/fleet/summary';
import type { FleetState, VehicleState } from '../../src/sim/fleet/types';
import { createRoadGraph, type RoadGraph } from '../../src/sim/roads/graph';
import { buildJunctionMap, findJunctionPath } from '../../src/sim/roads/junctions';
import {
  beginService,
  detectStopQueueDeadlocks,
  readStopQueue,
  releaseBay,
  requestBay,
} from '../../src/sim/roads/queues';
import { placeStop } from '../../src/sim/roads/stops';
import type { Route, RouteGroup, RouteOrder } from '../../src/sim/routes/types';
import type { GameState, LedgerEntry, TileCoord } from '../../src/sim/types';
import type { TransportKind } from '../../src/data/vehicles/types';

// FLT-013 100+ vehicle fleet soak (FLT-015 amendment: any mode, per-mode tick time).
//
// Headless 10 game year soak over the committed fleet modules:
// - 120 trucks on 4 routes (30 per route) with the FLT-003 state machine, FLT-004 order
//   service, RD-008 multi-bay stops and RD-009 bay queues.
// - 4 trains, 4 planes and 4 boats on 3 mixed-mode routes with simple straight-line
//   handlers and synthetic stops, so every mode is ticked and timed.
// - FLT-005 groups: one truck-only group and one mixed-mode group (truck + rail + air +
//   water routes), which also proves groups hold routes of different transport kinds.
// - ECO-001 ledger: every delivery records income and running cost against the vehicle.
//
// The test fails on a queue deadlock, queue leak, queue growth, stuck vehicle or alert.
// It reconciles route totals, group totals and cash with the ledger, and reports tick p95,
// per-mode tick p95 and memory use.

const MAP_SIZE = 24;
const ROAD_LINES = [2, 7, 12, 17, 22] as const;
const ROAD_START = 2;
const ROAD_END = 22;

const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const TICKS_PER_YEAR = 365 * TICKS_PER_DAY;
const SOAK_YEARS = 10;
const SOAK_TICKS = TICKS_PER_YEAR * SOAK_YEARS;

const ROUTE_COUNT = 4;
const TRUCKS_PER_ROUTE = 30;
const TRUCK_COUNT = ROUTE_COUNT * TRUCKS_PER_ROUTE;
const TRUCK_TYPE_ID = 'small_truck';
const CARGO_ID = 'grain';

const SERVICE_DWELL_TICKS = SETTINGS.stationDwellTicks;
const SOURCE_REFILL_PER_TICK = 30;
const SOURCE_CAP = 300;
const REVENUE_PER_UNIT = 24;
const RUNNING_COST_PER_DELIVERY = 15;
const MODE_CAPACITY = 40;
const MODE_REVENUE_PER_UNIT = 20;
const MODE_RUNNING_COST_PER_DELIVERY = 10;

const CHECK_INTERVAL_TICKS = 10;
const FRAME_TARGET_FPS = 60;
const FRAME_TARGET_MS = 1000 / FRAME_TARGET_FPS;
// Catastrophe guard only: far above real tick times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;
// QA-003 normal soak peaks near 239 ticks between deliveries for one truck.
const MAX_TICKS_WITHOUT_DELIVERY = 600;
const MAX_MODE_TICKS_WITHOUT_DELIVERY = 1200;
const MAX_QUEUE_ENTRIES = TRUCK_COUNT;
const MAX_WAITING_PER_STOP = TRUCKS_PER_ROUTE;
const MAX_WAITING_TOTAL = TRUCK_COUNT;

const SMALL_TRUCK = STAGE1_VEHICLE_TYPES.find((type) => type.id === TRUCK_TYPE_ID);
if (!SMALL_TRUCK) throw new Error(`Missing vehicle type ${TRUCK_TYPE_ID}.`);
const TRUCK_CAPACITY = SMALL_TRUCK.capacity;
const TRUCK_SPEED = SMALL_TRUCK.speedTilesPerSec;

type OrientationId = 0 | 1 | 2 | 3;
type StopRole = 'source' | 'sink';

interface RouteConfig {
  readonly name: string;
  readonly source: { readonly x: number; readonly y: number; readonly orientation: OrientationId; readonly label: string };
  readonly sink: { readonly x: number; readonly y: number; readonly orientation: OrientationId; readonly label: string };
}

const ROUTE_CONFIGS: readonly RouteConfig[] = [
  {
    name: 'Route 1: North vale',
    source: { x: 3, y: 6, orientation: 2, label: 'Source 1' },
    sink: { x: 15, y: 8, orientation: 0, label: 'Sink 1' },
  },
  {
    name: 'Route 2: Mill road',
    source: { x: 6, y: 11, orientation: 2, label: 'Source 2' },
    sink: { x: 16, y: 11, orientation: 2, label: 'Sink 2' },
  },
  {
    name: 'Route 3: Cross line',
    source: { x: 11, y: 6, orientation: 2, label: 'Source 3' },
    sink: { x: 19, y: 8, orientation: 0, label: 'Sink 3' },
  },
  {
    name: 'Route 4: Ridge run',
    source: { x: 6, y: 16, orientation: 2, label: 'Source 4' },
    sink: { x: 16, y: 18, orientation: 0, label: 'Sink 4' },
  },
];

interface ModeConfig {
  readonly transport: Exclude<TransportKind, 'truck'>;
  readonly name: string;
  readonly typeId: string;
  readonly speed: number;
  readonly count: number;
  readonly source: TileCoord;
  readonly sink: TileCoord;
}

const MODE_CONFIGS: readonly ModeConfig[] = [
  { transport: 'train', name: 'Rail line', typeId: 'shunter', speed: 3, count: 4, source: { x: 2, y: 3 }, sink: { x: 20, y: 3 } },
  { transport: 'plane', name: 'Air link', typeId: 'sky_hopper', speed: 4, count: 4, source: { x: 2, y: 20 }, sink: { x: 20, y: 20 } },
  { transport: 'boat', name: 'Sea lane', typeId: 'river_barge', speed: 2.5, count: 4, source: { x: 21, y: 2 }, sink: { x: 21, y: 20 } },
];
const MODE_VEHICLE_COUNT = MODE_CONFIGS.reduce((sum, config) => sum + config.count, 0);
const TOTAL_VEHICLES = TRUCK_COUNT + MODE_VEHICLE_COUNT;

interface PlacedStop {
  readonly id: number;
  readonly label: string;
  readonly role: StopRole;
  readonly routeIndex: number;
  readonly tile: TileCoord;
  readonly entry: TileCoord;
  readonly bays: number;
}

interface StopRuntime {
  readonly stopId: number;
  readonly role: StopRole;
  available: number;
  delivered: number;
}

interface VehicleSession {
  readonly stopId: number;
  phase: 'waiting' | 'serving';
  seenRelease: number;
}

interface MoneyTotals {
  readonly count: number;
  readonly income: number;
  readonly cost: number;
  readonly net: number;
}

interface TickTiming {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

interface FleetSoakResult {
  readonly state: GameState;
  readonly fleet: FleetState;
  readonly routes: readonly Route[];
  readonly groups: readonly RouteGroup[];
  readonly openingCash: number;
  readonly deliveredUnits: number;
  readonly deliveryCount: number;
  readonly deliveredUnitsByVehicle: readonly number[];
  readonly maxTicksWithoutDelivery: readonly number[];
  readonly deadlockChecks: number;
  readonly maxQueueEntries: number;
  readonly maxWaitingTotal: number;
  readonly maxWaitingPerStop: number;
  readonly yearMaxWaiting: readonly number[];
  readonly alertCount: number;
  readonly timing: TickTiming;
  readonly modeTiming: Readonly<Record<TransportKind, TickTiming>>;
  readonly heapStartBytes: number;
  readonly heapEndBytes: number;
  readonly heapPeakBytes: number;
  readonly report: string;
}

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function makeWorldState(): { state: GameState; heights: number[]; roads: boolean[] } {
  const heights = new Array<number>(MAP_SIZE * MAP_SIZE).fill(1);
  const roads = new Array<boolean>(MAP_SIZE * MAP_SIZE).fill(false);
  for (const line of ROAD_LINES) {
    for (let t = ROAD_START; t <= ROAD_END; t++) {
      roads[t * MAP_SIZE + line] = true;
      roads[line * MAP_SIZE + t] = true;
    }
  }
  const state = {
    mapSize: MAP_SIZE,
    heights,
    roads,
    nextId: 1,
    money: SETTINGS.startingMoney,
    day: 0,
    tickInDay: 0,
    ledger: [],
  } as unknown as GameState;
  return { state, heights, roads };
}

function placeTruckStop(
  state: GameState,
  config: RouteConfig['source'],
  role: StopRole,
  routeIndex: number,
): PlacedStop {
  const result = placeStop(state, {
    kind: 'truck_stop',
    tile: { x: config.x, y: config.y },
    orientation: config.orientation,
    bays: 2,
  });
  if (!result.ok || !result.stop) throw new Error(result.error ?? `${config.label} placement failed.`);
  const stop = result.stop;
  return {
    id: stop.id,
    label: config.label,
    role,
    routeIndex,
    tile: { x: stop.tile.x, y: stop.tile.y },
    entry: { x: stop.entry.x, y: stop.entry.y },
    bays: stop.bays,
  };
}

function makeOrder(id: number, stop: PlacedStop): RouteOrder {
  return {
    id,
    stopId: stop.id as RouteOrder['stopId'],
    tile: { x: stop.tile.x, y: stop.tile.y },
    load: 'load',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

function summarizeTiming(durations: readonly number[]): TickTiming {
  const sorted = [...durations].sort((a, b) => a - b);
  let total = 0;
  for (const duration of durations) total += duration;
  return {
    samples: durations.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: durations.length > 0 ? total / durations.length : 0,
  };
}

function straightPath(from: TileCoord, to: TileCoord): TileCoord[] {
  const path: TileCoord[] = [{ x: from.x, y: from.y }];
  let x = from.x;
  let y = from.y;
  while (x !== to.x) {
    x += to.x > x ? 1 : -1;
    path.push({ x, y });
  }
  while (y !== to.y) {
    y += to.y > y ? 1 : -1;
    path.push({ x, y });
  }
  if (path.length < 2) path.push({ x: to.x + 1, y: to.y });
  return path;
}

function makeModeHandler(config: ModeConfig): MovementHandler {
  return {
    transport: config.transport,
    planLeg(request: PlanLegRequest): PlanLegResult {
      return { ok: true, path: straightPath(request.vehicle.tile, request.stop.entryTile) };
    },
    drive(request: DriveRequest): DriveResult {
      const { vehicle, ticksPerSecond } = request;
      const path = vehicle.path;
      const n = path.length;
      const pathIndex = vehicle.pathIndex;
      if (n < 2 || pathIndex < 0 || pathIndex >= n - 1) {
        return {
          progress: 0,
          pathIndex: 0,
          tile: { x: vehicle.tile.x, y: vehicle.tile.y },
          lastDir: { dx: vehicle.lastDir.dx, dy: vehicle.lastDir.dy },
          arrived: true,
        };
      }
      const step = config.speed / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = vehicle.progress + step;
      let index = pathIndex;
      let guard = 0;
      while (progress >= 1 && guard < 256) {
        guard += 1;
        progress -= 1;
        if (index >= n - 2) {
          const last = path[n - 1]!;
          const before = path[n - 2]!;
          return {
            progress: 0,
            pathIndex: n - 1,
            tile: { x: last.x, y: last.y },
            lastDir: { dx: last.x - before.x, dy: last.y - before.y },
            arrived: true,
          };
        }
        index += 1;
      }
      if (progress >= 1) progress = 0.999999;
      const current = path[index]!;
      const next = path[index + 1]!;
      return {
        progress,
        pathIndex: index,
        tile: { x: current.x, y: current.y },
        lastDir: { dx: next.x - current.x, dy: next.y - current.y },
        arrived: false,
      };
    },
    isPathUsable(): boolean {
      return true;
    },
  };
}

function runFleetSoak(): FleetSoakResult {
  const { state, heights, roads } = makeWorldState();
  const openingCash = state.money;
  const heapStartBytes = process.memoryUsage().heapUsed;

  let nextId = state.nextId;
  const allocateId = (): number => {
    const id = nextId;
    nextId += 1;
    return id;
  };

  const stops: PlacedStop[] = [];
  for (let routeIndex = 0; routeIndex < ROUTE_COUNT; routeIndex++) {
    const config = ROUTE_CONFIGS[routeIndex]!;
    stops.push(placeTruckStop(state, config.source, 'source', routeIndex));
    stops.push(placeTruckStop(state, config.sink, 'sink', routeIndex));
  }
  nextId = state.nextId;

  const worldStops: StopInfo[] = stops.map((stop) => ({
    id: stop.id,
    kind: 'truck_stop',
    tile: { x: stop.tile.x, y: stop.tile.y },
    entryTile: { x: stop.entry.x, y: stop.entry.y },
    active: true,
  }));

  const fleet = createFleetState();
  const routes: Route[] = [];
  const routeStops: PlacedStop[][] = [];
  for (let routeIndex = 0; routeIndex < ROUTE_COUNT; routeIndex++) {
    const source = stops[routeIndex * 2]!;
    const sink = stops[routeIndex * 2 + 1]!;
    const route: Route = {
      id: allocateId(),
      name: ROUTE_CONFIGS[routeIndex]!.name,
      transport: 'truck',
      orders: [makeOrder(allocateId(), source), makeOrder(allocateId(), sink)],
      groupId: null,
    };
    routes.push(route);
    routeStops.push([source, sink]);
  }
  fleet.routes.push(...routes);

  const roadTiles: TileCoord[] = [];
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      if (roads[y * MAP_SIZE + x]) roadTiles.push({ x, y });
    }
  }

  for (let routeIndex = 0; routeIndex < ROUTE_COUNT; routeIndex++) {
    const route = routes[routeIndex]!;
    for (let truck = 0; truck < TRUCKS_PER_ROUTE; truck++) {
      const start = roadTiles[(routeIndex * 41 + truck * 13) % roadTiles.length]!;
      addVehicle(
        fleet,
        {
          name: `Route ${routeIndex + 1} Truck ${truck + 1}`,
          transport: 'truck',
          typeId: TRUCK_TYPE_ID,
          routeId: route.id,
          tile: { x: start.x, y: start.y },
          currentOrder: truck % 2,
        },
        allocateId,
      );
    }
  }

  // Mixed-mode routes with synthetic stops (no placed stop building needed for the soak).
  const modeRoutes: Route[] = [];
  const modeStops: { stop: PlacedStop; transport: TransportKind }[] = [];
  const modeVehiclesByTransport: Record<TransportKind, VehicleState[]> = {
    truck: fleet.vehicles.filter((vehicle) => vehicle.transport === 'truck'),
    train: [],
    plane: [],
    boat: [],
  };
  for (const config of MODE_CONFIGS) {
    const sourceId = allocateId();
    const sinkId = allocateId();
    const source: PlacedStop = {
      id: sourceId,
      label: `${config.name} source`,
      role: 'source',
      routeIndex: -1,
      tile: { ...config.source },
      entry: { ...config.source },
      bays: 1,
    };
    const sink: PlacedStop = {
      id: sinkId,
      label: `${config.name} sink`,
      role: 'sink',
      routeIndex: -1,
      tile: { ...config.sink },
      entry: { ...config.sink },
      bays: 1,
    };
    modeStops.push({ stop: source, transport: config.transport }, { stop: sink, transport: config.transport });
    worldStops.push(
      { id: sourceId, kind: config.transport === 'train' ? 'rail_station' : config.transport === 'plane' ? 'airport' : 'dock', tile: { ...source.tile }, entryTile: { ...source.entry }, active: true },
      { id: sinkId, kind: config.transport === 'train' ? 'rail_station' : config.transport === 'plane' ? 'airport' : 'dock', tile: { ...sink.tile }, entryTile: { ...sink.entry }, active: true },
    );
    const route: Route = {
      id: allocateId(),
      name: config.name,
      transport: config.transport,
      orders: [makeOrder(allocateId(), source), makeOrder(allocateId(), sink)],
      groupId: null,
    };
    modeRoutes.push(route);
    fleet.routes.push(route);
    for (let index = 0; index < config.count; index++) {
      const vehicle = addVehicle(
        fleet,
        {
          name: `${config.name} ${config.transport} ${index + 1}`,
          transport: config.transport,
          typeId: config.typeId,
          routeId: route.id,
          tile: { ...config.source },
          currentOrder: index % 2,
        },
        allocateId,
      );
      modeVehiclesByTransport[config.transport].push(vehicle);
    }
  }

  const world: StateMachineWorld = {
    mapSize: MAP_SIZE,
    roads,
    stops: worldStops,
    version: 0,
  };

  const routeVehicles: VehicleState[][] = routes.map((route) =>
    fleet.vehicles.filter((vehicle) => vehicle.routeId === route.id),
  );

  // FLT-005 groups: north group holds truck routes 1 and 2. South group holds truck routes
  // 3 and 4 plus the rail, air and water routes, so one group mixes all four transport kinds.
  const northResult = createGroup(
    fleet,
    { name: 'North truck chain', routeIds: [routes[0]!.id, routes[1]!.id] },
    allocateId,
  );
  if (!northResult.ok) throw new Error(`Group creation failed: ${northResult.errors.join(' ')}`);
  const southResult = createGroup(
    fleet,
    {
      name: 'South mixed chain',
      routeIds: [routes[2]!.id, routes[3]!.id, ...modeRoutes.map((route) => route.id)],
      vehicleIds: routeVehicles[2]!.slice(0, 1).map((vehicle) => vehicle.id),
    },
    allocateId,
  );
  if (!southResult.ok) throw new Error(`Group creation failed: ${southResult.errors.join(' ')}`);
  const groups: RouteGroup[] = [northResult.group, southResult.group];

  const runtimes = new Map<number, StopRuntime>();
  for (const stop of stops) {
    runtimes.set(stop.id, {
      stopId: stop.id,
      role: stop.role,
      available: stop.role === 'source' ? SOURCE_CAP : 0,
      delivered: 0,
    });
  }
  for (const { stop } of modeStops) {
    runtimes.set(stop.id, {
      stopId: stop.id,
      role: stop.role,
      available: stop.role === 'source' ? SOURCE_CAP : 0,
      delivered: 0,
    });
  }

  const sessions = new Map<number, VehicleSession>();
  const stopReleaseVersion = new Map<number, number>();
  for (const stop of stops) stopReleaseVersion.set(stop.id, 0);

  const vehicleIndexById = new Map<number, number>();
  for (let index = 0; index < fleet.vehicles.length; index++) {
    vehicleIndexById.set(fleet.vehicles[index]!.id, index);
  }
  const deliveredUnitsByVehicle = new Array<number>(TOTAL_VEHICLES).fill(0);
  const currentGapByVehicle = new Array<number>(TOTAL_VEHICLES).fill(0);
  const maxGapByVehicle = new Array<number>(TOTAL_VEHICLES).fill(0);

  const graph: RoadGraph = createRoadGraph({
    state: { mapSize: MAP_SIZE, heights, roads },
    graphVersion: 0,
  });
  const junctions = buildJunctionMap(graph);
  const pathCache = new Map<string, readonly TileCoord[]>();

  const truckHandler: MovementHandler = {
    transport: 'truck',
    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, stop } = request;
      const key = `${vehicle.tile.x},${vehicle.tile.y}>${stop.entryTile.x},${stop.entryTile.y}`;
      let path = pathCache.get(key);
      if (!path) {
        const found = findJunctionPath(graph, vehicle.tile, stop.entryTile, { junctions });
        if (!found) {
          return { ok: false, alert: `No road path from (${vehicle.tile.x},${vehicle.tile.y}) to stop ${stop.id}.` };
        }
        path = found.path.map((tile) => ({ x: tile.x, y: tile.y }));
        pathCache.set(key, path);
      }
      return { ok: true, path };
    },
    drive(request: DriveRequest): DriveResult {
      const { vehicle, ticksPerSecond } = request;
      const path = vehicle.path;
      const n = path.length;
      const pathIndex = vehicle.pathIndex;
      if (n < 2 || pathIndex < 0 || pathIndex >= n - 1) {
        return {
          progress: 0,
          pathIndex: 0,
          tile: { x: vehicle.tile.x, y: vehicle.tile.y },
          lastDir: { dx: vehicle.lastDir.dx, dy: vehicle.lastDir.dy },
          arrived: true,
        };
      }
      const step = TRUCK_SPEED / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = vehicle.progress + step;
      let index = pathIndex;
      let guard = 0;
      while (progress >= 1 && guard < 256) {
        guard += 1;
        progress -= 1;
        if (index >= n - 2) {
          const last = path[n - 1]!;
          const before = path[n - 2]!;
          return {
            progress: 0,
            pathIndex: n - 1,
            tile: { x: last.x, y: last.y },
            lastDir: { dx: last.x - before.x, dy: last.y - before.y },
            arrived: true,
          };
        }
        index += 1;
      }
      if (progress >= 1) progress = 0.999999;
      const current = path[index]!;
      const next = path[index + 1]!;
      return {
        progress,
        pathIndex: index,
        tile: { x: current.x, y: current.y },
        lastDir: { dx: next.x - current.x, dy: next.y - current.y },
        arrived: false,
      };
    },
    isPathUsable(): boolean {
      return true;
    },
  };

  let deliveredUnitsTotal = 0;
  let deliveryCount = 0;
  let currentTick = 0;
  const stopsByStopId = new Map<number, PlacedStop>();
  for (const stop of stops) stopsByStopId.set(stop.id, stop);
  for (const { stop } of modeStops) stopsByStopId.set(stop.id, stop);

  const serve = (vehicle: VehicleState, stopId: number, order: Readonly<RouteOrder>, mode: boolean): void => {
    const runtime = runtimes.get(stopId);
    if (!runtime) throw new Error(`No runtime for stop ${stopId}.`);
    const unit = vehicle.units[0];
    if (!unit) throw new Error(`Vehicle ${vehicle.id} has no unit.`);
    const capacity = mode ? MODE_CAPACITY : TRUCK_CAPACITY;
    const amount = unit.cargo?.amount ?? 0;
    const hold = {
      cargoId: unit.cargo?.typeId ?? null,
      amount,
      free: Math.max(0, capacity - amount),
      accepts: null,
    };
    const goods: StopGoods =
      runtime.role === 'source'
        ? { unload: [], available: runtime.available > 0 ? { [CARGO_ID]: runtime.available } : {} }
        : { unload: [{ cargoId: CARGO_ID, room: null }], available: {} };
    const result = executeOrderService(order, { holds: [hold] }, goods, {
      dwellTicks: mode ? 1 : SERVICE_DWELL_TICKS,
    });
    if (!result.ok) {
      throw new Error(`Stop service failed for vehicle ${vehicle.id} at stop ${stopId}: ${result.errors.join(' ')}`);
    }
    const execution = result.execution;
    const nextHold = execution.holds[0];
    if (!nextHold) throw new Error(`Order service lost the hold for vehicle ${vehicle.id}.`);
    unit.cargo =
      nextHold.cargoId !== null && nextHold.amount > 0
        ? { typeId: nextHold.cargoId, amount: nextHold.amount }
        : null;

    if (runtime.role === 'source') {
      runtime.available = execution.available[CARGO_ID] ?? 0;
      return;
    }

    const unloaded = execution.unloaded.reduce((sum, move) => sum + move.amount, 0);
    runtime.delivered += unloaded;
    if (unloaded <= 0) return;

    const revenue = unloaded * (mode ? MODE_REVENUE_PER_UNIT : REVENUE_PER_UNIT);
    const runningCost = mode ? MODE_RUNNING_COST_PER_DELIVERY : RUNNING_COST_PER_DELIVERY;
    recordDeliveryIncome(state, {
      amount: revenue,
      refId: vehicle.id,
      note: `Delivery at ${stopsByStopId.get(stopId)?.label ?? `stop ${stopId}`}`,
    });
    recordRunningCost(state, {
      amount: runningCost,
      refId: vehicle.id,
      note: 'Trip running cost',
    });
    vehicle.incomeTotal += revenue;
    vehicle.runningCostTotal += runningCost;
    vehicle.trips += 1;

    deliveredUnitsTotal += unloaded;
    deliveryCount += 1;
    const vehicleIndex = vehicleIndexById.get(vehicle.id);
    if (vehicleIndex === undefined) throw new Error(`Unknown vehicle ${vehicle.id}.`);
    deliveredUnitsByVehicle[vehicleIndex] = (deliveredUnitsByVehicle[vehicleIndex] ?? 0) + unloaded;
    currentGapByVehicle[vehicleIndex] = 0;
  };

  const startBayService = (vehicle: VehicleState, stopId: number, order: Readonly<RouteOrder>): void => {
    const begin = beginService(state, stopId, vehicle.id);
    if (!begin.ok) {
      throw new Error(`beginService failed for truck ${vehicle.id} at stop ${stopId}: ${begin.error}`);
    }
    serve(vehicle, stopId, order, false);
  };

  const stopService: StopService = {
    arrive(request: StopArrivalRequest): StopArrivalOutcome {
      const { vehicle, order, stop } = request;
      if (stop.kind !== 'truck_stop') {
        serve(vehicle, stop.id, order, true);
        return { dwellTicks: 1, dwellReason: 'dwell' };
      }
      const result = requestBay(state, stop.id, 'truck', vehicle.id, { arrivedTick: currentTick });
      if (!result.ok) {
        throw new Error(`Bay request failed for truck ${vehicle.id} at stop ${stop.id}: ${result.error}`);
      }
      if (result.assignedBay !== null && result.assignedBay !== undefined) {
        startBayService(vehicle, stop.id, order);
        sessions.set(vehicle.id, {
          stopId: stop.id,
          phase: 'serving',
          seenRelease: stopReleaseVersion.get(stop.id) ?? 0,
        });
        return { dwellTicks: SERVICE_DWELL_TICKS, dwellReason: 'dwell' };
      }
      sessions.set(vehicle.id, {
        stopId: stop.id,
        phase: 'waiting',
        seenRelease: stopReleaseVersion.get(stop.id) ?? 0,
      });
      return { dwellTicks: 1, dwellReason: 'dwell' };
    },

    dwell(request: StopDwellRequest): StopDwellOutcome | void {
      const { vehicle, order, stop } = request;
      if (stop.kind !== 'truck_stop') {
        if (vehicle.dwellTicks <= 0) return { leave: true, alert: null };
        return;
      }
      const session = sessions.get(vehicle.id);
      if (!session || session.stopId !== stop.id) {
        return { dwellTicks: 1, dwellReason: 'dwell' };
      }
      if (session.phase === 'waiting') {
        const version = stopReleaseVersion.get(stop.id) ?? 0;
        if (version !== session.seenRelease) {
          session.seenRelease = version;
          const result = requestBay(state, stop.id, 'truck', vehicle.id);
          if (!result.ok) {
            throw new Error(`Queue refresh failed for truck ${vehicle.id}: ${result.error}`);
          }
          if (result.assignedBay !== null && result.assignedBay !== undefined) {
            startBayService(vehicle, stop.id, order);
            session.phase = 'serving';
            return { dwellTicks: SERVICE_DWELL_TICKS, dwellReason: 'dwell', alert: null };
          }
        }
        return { dwellTicks: 1, dwellReason: 'dwell' };
      }
      if (vehicle.dwellTicks <= 0) {
        const result = releaseBay(state, stop.id, vehicle.id);
        if (!result.ok) {
          throw new Error(`Bay release failed for truck ${vehicle.id} at stop ${stop.id}: ${result.error}`);
        }
        stopReleaseVersion.set(stop.id, (stopReleaseVersion.get(stop.id) ?? 0) + 1);
        sessions.delete(vehicle.id);
        return { leave: true, alert: null };
      }
      return;
    },
  };

  const machines = createMachineStore();
  const handlers: Partial<Record<TransportKind, MovementHandler>> = { truck: truckHandler };
  for (const config of MODE_CONFIGS) handlers[config.transport] = makeModeHandler(config);
  const options: StateMachineOptions = {
    handlers,
    ticksPerSecond: SETTINGS.ticksPerSecond,
    stopService,
  };

  const yearMaxWaiting = new Array<number>(SOAK_YEARS).fill(0);
  const totalDurations = new Array<number>(SOAK_TICKS).fill(0);
  const modeDurations: Record<TransportKind, number[]> = {
    truck: new Array<number>(SOAK_TICKS).fill(0),
    train: new Array<number>(SOAK_TICKS).fill(0),
    plane: new Array<number>(SOAK_TICKS).fill(0),
    boat: new Array<number>(SOAK_TICKS).fill(0),
  };
  let maxQueueEntries = 0;
  let maxWaitingTotal = 0;
  let maxWaitingPerStop = 0;
  let deadlockChecks = 0;
  let heapPeakBytes = heapStartBytes;

  for (let tick = 0; tick < SOAK_TICKS; tick++) {
    const tickStarted = performance.now();
    currentTick = tick;
    state.day = Math.floor(tick / TICKS_PER_DAY);
    state.tickInDay = tick % TICKS_PER_DAY;

    for (const runtime of runtimes.values()) {
      if (runtime.role === 'source') {
        runtime.available = Math.min(SOURCE_CAP, runtime.available + SOURCE_REFILL_PER_TICK);
      }
    }

    for (const transport of ['truck', 'train', 'plane', 'boat'] as const) {
      const started = performance.now();
      tickFleet(modeVehiclesByTransport[transport], fleet, machines, world, options);
      modeDurations[transport][tick] = performance.now() - started;
    }

    for (let index = 0; index < TOTAL_VEHICLES; index++) {
      const gap = (currentGapByVehicle[index] ?? 0) + 1;
      currentGapByVehicle[index] = gap;
      if (gap > (maxGapByVehicle[index] ?? 0)) maxGapByVehicle[index] = gap;
    }

    if (tick % CHECK_INTERVAL_TICKS === 0) {
      const deadlock = detectStopQueueDeadlocks(state);
      deadlockChecks += 1;
      if (deadlock.deadlocked) {
        throw new Error(
          `Queue deadlock at tick ${tick}: trucks ${deadlock.vehicleIds.join(', ')} at stops ${deadlock.stopIds.join(', ')}.`,
        );
      }

      const queue = readStopQueue(state);
      const entries = queue?.entries ?? [];
      if (entries.length > MAX_QUEUE_ENTRIES) {
        throw new Error(`Unbounded queue growth at tick ${tick}: ${entries.length} queue entries for ${TRUCK_COUNT} trucks.`);
      }
      if (entries.length > maxQueueEntries) maxQueueEntries = entries.length;

      let waitingTotal = 0;
      const waitingNow = new Map<number, number>();
      for (const entry of entries) {
        if (entry.status !== 'waiting') continue;
        waitingTotal += 1;
        waitingNow.set(entry.stopId, (waitingNow.get(entry.stopId) ?? 0) + 1);
      }
      if (waitingTotal > maxWaitingTotal) maxWaitingTotal = waitingTotal;
      if (waitingTotal > MAX_WAITING_TOTAL) {
        throw new Error(`Unbounded waiting line at tick ${tick}: ${waitingTotal} trucks wait at once.`);
      }
      for (const [stopId, count] of waitingNow) {
        if (count > MAX_WAITING_PER_STOP) {
          throw new Error(`Unbounded queue at stop ${stopId} at tick ${tick}: ${count} waiting trucks.`);
        }
        if (count > maxWaitingPerStop) maxWaitingPerStop = count;
      }
      const year = Math.floor(tick / TICKS_PER_YEAR);
      if (waitingTotal > (yearMaxWaiting[year] ?? 0)) yearMaxWaiting[year] = waitingTotal;
    }

    if (tick % 1000 === 0) {
      const heap = process.memoryUsage().heapUsed;
      if (heap > heapPeakBytes) heapPeakBytes = heap;
    }

    totalDurations[tick] = performance.now() - tickStarted;
  }

  const alerts = listFleetAlerts(fleet);
  for (let index = 0; index < TOTAL_VEHICLES; index++) {
    const vehicle = fleet.vehicles[index]!;
    const delivered = deliveredUnitsByVehicle[index] ?? 0;
    const gap = maxGapByVehicle[index] ?? 0;
    const limit = vehicle.transport === 'truck' ? MAX_TICKS_WITHOUT_DELIVERY : MAX_MODE_TICKS_WITHOUT_DELIVERY;
    if (delivered <= 0) {
      throw new Error(`Vehicle ${vehicle.id} (${vehicle.name}) delivered nothing in the soak.`);
    }
    if (gap > limit) {
      throw new Error(
        `Vehicle ${vehicle.id} (${vehicle.name}) was stuck for ${gap} ticks without a delivery (limit ${limit}).`,
      );
    }
    if (vehicle.alert !== null && vehicle.alert.trim().length > 0) {
      throw new Error(`Vehicle ${vehicle.id} (${vehicle.name}) has an alert: ${vehicle.alert}`);
    }
  }

  const timing = summarizeTiming(totalDurations);
  const modeTiming: Record<TransportKind, TickTiming> = {
    truck: summarizeTiming(modeDurations.truck),
    train: summarizeTiming(modeDurations.train),
    plane: summarizeTiming(modeDurations.plane),
    boat: summarizeTiming(modeDurations.boat),
  };
  const heapEndBytes = process.memoryUsage().heapUsed;
  const report =
    `FLT-013 soak report: ${fleet.vehicles.length} vehicles (${TRUCK_COUNT} trucks, ${modeVehiclesByTransport.train.length} trains, ` +
    `${modeVehiclesByTransport.plane.length} planes, ${modeVehiclesByTransport.boat.length} boats), ${fleet.routes.length} routes, ` +
    `${fleet.groups.length} groups, ${SOAK_YEARS} game years (${SOAK_TICKS} ticks); ` +
    `tick p50 ${timing.p50Ms.toFixed(4)} ms, tick p95 ${timing.p95Ms.toFixed(4)} ms, tick max ${timing.maxMs.toFixed(4)} ms; ` +
    `per-mode p95: truck ${modeTiming.truck.p95Ms.toFixed(4)} ms, train ${modeTiming.train.p95Ms.toFixed(4)} ms, ` +
    `plane ${modeTiming.plane.p95Ms.toFixed(4)} ms, boat ${modeTiming.boat.p95Ms.toFixed(4)} ms; ` +
    `heap start ${(heapStartBytes / 1048576).toFixed(1)} MB, end ${(heapEndBytes / 1048576).toFixed(1)} MB, ` +
    `peak ${(heapPeakBytes / 1048576).toFixed(1)} MB; frame target ${FRAME_TARGET_MS.toFixed(2)} ms (${FRAME_TARGET_FPS} fps): ` +
    `${timing.p95Ms <= FRAME_TARGET_MS ? 'PASS' : 'FAIL'}`;

  return {
    state,
    fleet,
    routes: fleet.routes,
    groups,
    openingCash,
    deliveredUnits: deliveredUnitsTotal,
    deliveryCount,
    deliveredUnitsByVehicle,
    maxTicksWithoutDelivery: maxGapByVehicle,
    deadlockChecks,
    maxQueueEntries,
    maxWaitingTotal,
    maxWaitingPerStop,
    yearMaxWaiting,
    alertCount: alerts.length,
    timing,
    modeTiming,
    heapStartBytes,
    heapEndBytes,
    heapPeakBytes,
    report,
  };
}

function sumLedger(entries: readonly LedgerEntry[]): MoneyTotals {
  let income = 0;
  let cost = 0;
  let count = 0;
  for (const entry of entries) {
    count += 1;
    if (entry.amount > 0) income += entry.amount;
    else cost -= entry.amount;
  }
  const roundedIncome = roundCents(income);
  const roundedCost = roundCents(cost);
  return { count, income: roundedIncome, cost: roundedCost, net: roundCents(roundedIncome - roundedCost) };
}

function computeRouteTotals(fleet: FleetState, ledger: readonly LedgerEntry[]): {
  readonly totalsByRoute: ReadonlyMap<number, MoneyTotals>;
  readonly unassigned: MoneyTotals;
} {
  const routeByVehicle = new Map<number, number>();
  for (const vehicle of fleet.vehicles) {
    if (vehicle.routeId !== null) routeByVehicle.set(vehicle.id, vehicle.routeId);
  }
  const buckets = new Map<number, LedgerEntry[]>();
  for (const route of fleet.routes) buckets.set(route.id, []);
  const unassignedEntries: LedgerEntry[] = [];
  for (const entry of ledger) {
    const routeId = entry.refId === null ? undefined : routeByVehicle.get(entry.refId);
    if (routeId === undefined) {
      unassignedEntries.push(entry);
      continue;
    }
    const bucket = buckets.get(routeId);
    if (bucket) bucket.push(entry);
    else unassignedEntries.push(entry);
  }
  const totalsByRoute = new Map<number, MoneyTotals>();
  for (const [routeId, entries] of buckets) totalsByRoute.set(routeId, sumLedger(entries));
  return { totalsByRoute, unassigned: sumLedger(unassignedEntries) };
}

function computeGroupTotals(fleet: FleetState, group: RouteGroup, ledger: readonly LedgerEntry[]): {
  readonly totals: MoneyTotals;
  readonly memberVehicles: readonly VehicleState[];
  readonly memberRoutes: readonly Route[];
} {
  const memberRoutes = getGroupRoutes(fleet, group.id);
  const directVehicles = getGroupVehicles(fleet, group.id);
  const routeIds = new Set(memberRoutes.map((route) => route.id));
  const directIds = new Set(directVehicles.map((vehicle) => vehicle.id));
  const memberVehicles = fleet.vehicles.filter(
    (vehicle) =>
      (vehicle.routeId !== null && routeIds.has(vehicle.routeId)) || directIds.has(vehicle.id),
  );
  const memberIds = new Set(memberVehicles.map((vehicle) => vehicle.id));
  const entries = ledger.filter((entry) => entry.refId !== null && memberIds.has(entry.refId));
  return { totals: sumLedger(entries), memberVehicles, memberRoutes };
}

function expectTotalsEqual(actual: MoneyTotals, expected: MoneyTotals, label: string): void {
  expect(actual.count, `${label} count`).toBe(expected.count);
  expect(actual.income, `${label} income`).toBe(expected.income);
  expect(actual.cost, `${label} cost`).toBe(expected.cost);
  expect(actual.net, `${label} net`).toBe(expected.net);
}

describe('FLT-013 100+ vehicle fleet soak', () => {
  test('132 vehicles of all four modes run 10 game years headless and reconcile with the ledger', () => {
    const result = runFleetSoak();
    const { state, fleet, routes, groups, openingCash } = result;
    console.log(result.report);

    // Scale and activity.
    expect(fleet.vehicles.length).toBe(TOTAL_VEHICLES);
    expect(TOTAL_VEHICLES).toBeGreaterThanOrEqual(100);
    expect(fleet.vehicles.filter((vehicle) => vehicle.transport === 'truck').length).toBe(TRUCK_COUNT);
    expect(fleet.vehicles.filter((vehicle) => vehicle.transport === 'train').length).toBe(4);
    expect(fleet.vehicles.filter((vehicle) => vehicle.transport === 'plane').length).toBe(4);
    expect(fleet.vehicles.filter((vehicle) => vehicle.transport === 'boat').length).toBe(4);
    expect(routes.length).toBe(ROUTE_COUNT + MODE_CONFIGS.length);
    expect(groups.length).toBe(2);
    expect(result.deliveryCount).toBeGreaterThan(TOTAL_VEHICLES * 50);
    expect(result.deliveredUnits).toBeGreaterThan(0);
    expect(result.alertCount).toBe(0);

    // Every vehicle stays active and delivers, with a bounded gap between deliveries.
    expect(result.deliveredUnitsByVehicle.length).toBe(TOTAL_VEHICLES);
    for (let index = 0; index < TOTAL_VEHICLES; index++) {
      const vehicle = fleet.vehicles[index]!;
      expect(result.deliveredUnitsByVehicle[index] ?? 0, `${vehicle.name} units`).toBeGreaterThan(0);
      const limit = vehicle.transport === 'truck' ? MAX_TICKS_WITHOUT_DELIVERY : MAX_MODE_TICKS_WITHOUT_DELIVERY;
      expect(result.maxTicksWithoutDelivery[index] ?? 0, `${vehicle.name} gap`).toBeLessThanOrEqual(limit);
    }
    expect(result.deadlockChecks).toBe(Math.ceil(SOAK_TICKS / CHECK_INTERVAL_TICKS));

    // Queues stay bounded and stable across the ten game years.
    expect(result.maxQueueEntries).toBeLessThanOrEqual(MAX_QUEUE_ENTRIES);
    expect(result.maxWaitingTotal).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    expect(result.maxWaitingPerStop).toBeLessThanOrEqual(MAX_WAITING_PER_STOP);
    expect(result.yearMaxWaiting.length).toBe(SOAK_YEARS);
    for (const yearMax of result.yearMaxWaiting) {
      expect(yearMax).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    }

    // Ledger integrity: valid entries, cash reconciliation and route attribution.
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    const totals: LedgerTotals = ledgerTotals(state.ledger);
    expect(totals.count).toBe(result.deliveryCount * 2);
    expect(totals.income).toBeGreaterThan(0);
    expect(totals.expenses).toBeGreaterThan(0);
    expect(totals.net).toBe(totals.income - totals.expenses);
    const cash = reconcileCash(state.ledger, openingCash, state.money);
    expect(cash.balanced).toBe(true);
    expect(cash.difference).toBe(0);
    expect(state.money).toBe(openingCash + totals.net);
    expect(state.ledger.filter((entry) => entry.category === 'delivery').length).toBe(result.deliveryCount);
    expect(state.ledger.filter((entry) => entry.category === 'running_cost').length).toBe(result.deliveryCount);

    // Route totals: every ledger line is attributed to the vehicle's route.
    const { totalsByRoute, unassigned } = computeRouteTotals(fleet, state.ledger);
    expect(unassigned).toEqual({ count: 0, income: 0, cost: 0, net: 0 });
    expect(totalsByRoute.size).toBe(routes.length);
    let routeIncome = 0;
    let routeCost = 0;
    let routeCount = 0;
    for (const route of routes) {
      const routeTotal = totalsByRoute.get(route.id);
      expect(routeTotal, `route ${route.name}`).toBeDefined();
      expect(routeTotal!.count).toBeGreaterThan(0);
      expect(routeTotal!.income).toBeGreaterThan(0);
      expect(routeTotal!.cost).toBeGreaterThan(0);
      routeIncome += routeTotal!.income;
      routeCost += routeTotal!.cost;
      routeCount += routeTotal!.count;
    }
    expect(routeIncome).toBe(totals.income);
    expect(routeCost).toBe(totals.expenses);
    expect(routeCount).toBe(totals.count);

    // Group totals: the two groups cover every route and vehicle once, and one group mixes
    // all four transport kinds (FLT-015).
    const northKinds = getGroupTransportKinds(fleet, groups[0]!.id);
    const southKinds = getGroupTransportKinds(fleet, groups[1]!.id);
    expect([...northKinds]).toEqual(['truck']);
    expect([...southKinds].sort()).toEqual(['boat', 'plane', 'train', 'truck']);
    let groupIncome = 0;
    let groupCost = 0;
    let groupCount = 0;
    let groupVehicles = 0;
    for (const group of groups) {
      const groupTotals = computeGroupTotals(fleet, group, state.ledger);
      expect(groupTotals.memberRoutes.length).toBeGreaterThan(0);
      expect(groupTotals.memberVehicles.length).toBeGreaterThan(0);
      expect(groupTotals.totals.count).toBeGreaterThan(0);
      expect(groupTotals.totals.income).toBeGreaterThan(0);
      expect(groupTotals.totals.cost).toBeGreaterThan(0);
      groupIncome += groupTotals.totals.income;
      groupCost += groupTotals.totals.cost;
      groupCount += groupTotals.totals.count;
      groupVehicles += groupTotals.memberVehicles.length;
    }
    expect(groupIncome).toBe(totals.income);
    expect(groupCost).toBe(totals.expenses);
    expect(groupCount).toBe(totals.count);
    expect(groupVehicles).toBe(TOTAL_VEHICLES);
    expectTotalsEqual(
      { count: groupCount, income: groupIncome, cost: groupCost, net: roundCents(groupIncome - groupCost) },
      { count: totals.count, income: totals.income, cost: totals.expenses, net: totals.net },
      'group vs ledger',
    );

    // Soak reports tick p95, per-mode tick time and memory. The 60 fps frame target is a
    // benchmark budget, not a gate assertion: a busy machine must not fail this test. Check
    // finite ordering invariants and a generous stall ceiling instead.
    expect(result.timing.samples).toBe(SOAK_TICKS);
    expect(Number.isFinite(result.timing.p95Ms)).toBe(true);
    expect(result.timing.p50Ms).toBeGreaterThanOrEqual(0);
    expect(result.timing.p50Ms).toBeLessThanOrEqual(result.timing.p95Ms);
    expect(result.timing.maxMs).toBeGreaterThanOrEqual(result.timing.p95Ms);
    expect(result.timing.meanMs).toBeLessThanOrEqual(result.timing.maxMs + 1e-9);
    expect(result.timing.p95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    for (const transport of ['truck', 'train', 'plane', 'boat'] as const) {
      const mode = result.modeTiming[transport];
      expect(mode.samples).toBe(SOAK_TICKS);
      expect(mode.p50Ms).toBeGreaterThanOrEqual(0);
      expect(mode.p50Ms).toBeLessThanOrEqual(mode.p95Ms);
      expect(mode.maxMs).toBeGreaterThanOrEqual(mode.p95Ms);
      expect(mode.meanMs).toBeLessThanOrEqual(mode.maxMs + 1e-9);
      expect(mode.p95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    }
    expect(result.heapStartBytes).toBeGreaterThan(0);
    expect(result.heapEndBytes).toBeGreaterThan(0);
    expect(result.heapPeakBytes).toBeGreaterThanOrEqual(result.heapStartBytes);
    expect(result.report).toContain('FLT-013 soak report');
    expect(result.report).toContain('per-mode p95');
    expect(result.report).toContain('heap');
    // The report verdict follows the measured timing (PASS or FAIL), not a fixed outcome.
    const verdict = result.timing.p95Ms <= FRAME_TARGET_MS ? 'PASS' : 'FAIL';
    expect(result.report).toContain(
      `frame target ${FRAME_TARGET_MS.toFixed(2)} ms (${FRAME_TARGET_FPS} fps): ${verdict}`,
    );
  }, 120000);
});
