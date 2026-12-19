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
import { listFleetAlerts, summarizeRoutes } from '../../src/sim/fleet/summary';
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

// QA-003 fleet and route soak tests.
//
// Headless Stage 2 scale soak over the committed systems modules:
// - FLT-003 fleet state machine (tickFleet) with a cached junction-aware truck handler.
// - FLT-004 order service (executeOrderService) for source loading and sink unloading.
// - FLT-005 fleet groups: two chain groups cover all five routes (routes plus direct vehicles).
// - RD-008 multi-bay truck stops and RD-009 bay queues with deadlock checks.
// - ECO-001 ledger: every delivery records income and every delivery records a running cost
//   against the delivering truck, so cash and ledger stay in sync.
//
// 150 trucks (30 per route) run 5 routes for 5 game years (36,500 ticks) on a 24 x 24 road
// grid with 25 junctions. The test fails on a queue deadlock, a queue leak, queue growth or a
// stuck truck. It also reconciles route totals, group totals and fleet summaries with the
// ledger and reports the measured tick p95 against the 60 fps frame target.

const MAP_SIZE = 24;
const ROAD_LINES = [2, 7, 12, 17, 22] as const;
const ROAD_START = 2;
const ROAD_END = 22;

const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const TICKS_PER_YEAR = 365 * TICKS_PER_DAY;
const SOAK_YEARS = 5;
const SOAK_TICKS = TICKS_PER_YEAR * SOAK_YEARS;

const ROUTE_COUNT = 5;
const TRUCKS_PER_ROUTE = 30;
const TRUCK_COUNT = ROUTE_COUNT * TRUCKS_PER_ROUTE;
const TRUCK_TYPE_ID = 'small_truck';
const CARGO_ID = 'grain';

const SERVICE_DWELL_TICKS = SETTINGS.stationDwellTicks;
const SOURCE_REFILL_PER_TICK = 30;
const SOURCE_CAP = 300;
const REVENUE_PER_UNIT = 24;
const RUNNING_COST_PER_DELIVERY = 15;

const CHECK_INTERVAL_TICKS = 10;
const FRAME_TARGET_FPS = 60;
const FRAME_TARGET_MS = 1000 / FRAME_TARGET_FPS;
// Catastrophe guard only: far above real tick times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;
// Normal soak results peak near 239 ticks between deliveries for one truck.
const MAX_TICKS_WITHOUT_DELIVERY = 600;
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

// Five routes on separate horizontal road lines. Every stop footprint is land next to a road
// and every entry tile sits on a road. Routes cross junctions along the line they run on.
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
  {
    name: 'Route 5: South line',
    source: { x: 4, y: 21, orientation: 2, label: 'Source 5' },
    sink: { x: 14, y: 21, orientation: 2, label: 'Sink 5' },
  },
];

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
  readonly deliveredUnitsByTruck: readonly number[];
  readonly maxTicksWithoutDelivery: readonly number[];
  readonly deadlockChecks: number;
  readonly maxQueueEntries: number;
  readonly maxWaitingTotal: number;
  readonly maxWaitingPerStop: number;
  readonly yearMaxWaiting: readonly number[];
  readonly alertCount: number;
  readonly timing: TickTiming;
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
      roads[t * MAP_SIZE + line] = true; // Vertical road at x = line.
      roads[line * MAP_SIZE + t] = true; // Horizontal road at y = line.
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

function formatSoakReport(result: FleetSoakResult): string {
  const { timing } = result;
  const target = `frame target ${FRAME_TARGET_MS.toFixed(2)} ms (${FRAME_TARGET_FPS} fps)`;
  const verdict = timing.p95Ms <= FRAME_TARGET_MS ? 'PASS' : 'FAIL';
  return (
    `QA-003 soak report: ${result.fleet.vehicles.length} trucks, ${result.routes.length} routes, ` +
    `${SOAK_TICKS} ticks; tick p50 ${timing.p50Ms.toFixed(4)} ms, tick p95 ${timing.p95Ms.toFixed(4)} ms, ` +
    `tick max ${timing.maxMs.toFixed(4)} ms; ${target}: ${verdict}`
  );
}

function runFleetSoak(stuckTickLimit: number): FleetSoakResult {
  const { state, heights, roads } = makeWorldState();
  const openingCash = state.money;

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
  const world: StateMachineWorld = {
    mapSize: MAP_SIZE,
    roads,
    stops: worldStops,
    version: 0,
  };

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
      const vehicle = addVehicle(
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
      if (vehicle.id < 1) throw new Error('Truck id must be positive.');
    }
  }

  const routeVehicles: VehicleState[][] = routes.map((route) =>
    fleet.vehicles.filter((vehicle) => vehicle.routeId === route.id),
  );

  // FLT-005 groups: the north group holds routes 1 and 2 plus the 30 trucks of route 3 as
  // direct vehicle members; the south group holds routes 4 and 5. Together they cover every
  // truck exactly once for chain P&L.
  const northResult = createGroup(
    fleet,
    {
      name: 'North chain',
      routeIds: [routes[0]!.id, routes[1]!.id],
      vehicleIds: routeVehicles[2]!.map((vehicle) => vehicle.id),
    },
    allocateId,
  );
  if (!northResult.ok) throw new Error(`Group creation failed: ${northResult.errors.join(' ')}`);
  const southResult = createGroup(
    fleet,
    {
      name: 'South chain',
      routeIds: [routes[3]!.id, routes[4]!.id],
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

  const sessions = new Map<number, VehicleSession>();
  const stopReleaseVersion = new Map<number, number>();
  for (const stop of stops) stopReleaseVersion.set(stop.id, 0);

  const vehicleIndexById = new Map<number, number>();
  for (let index = 0; index < fleet.vehicles.length; index++) {
    vehicleIndexById.set(fleet.vehicles[index]!.id, index);
  }
  const deliveredUnitsByTruck = new Array<number>(TRUCK_COUNT).fill(0);
  const currentGapByTruck = new Array<number>(TRUCK_COUNT).fill(0);
  const maxGapByTruck = new Array<number>(TRUCK_COUNT).fill(0);

  const graph: RoadGraph = createRoadGraph({
    state: { mapSize: MAP_SIZE, heights, roads },
    graphVersion: 0,
  });
  const junctions = buildJunctionMap(graph);
  const pathCache = new Map<string, readonly TileCoord[]>();

  const handler: MovementHandler = {
    transport: 'truck',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, stop } = request;
      const key = `${vehicle.tile.x},${vehicle.tile.y}>${stop.entryTile.x},${stop.entryTile.y}`;
      let path = pathCache.get(key);
      if (!path) {
        const found = findJunctionPath(graph, vehicle.tile, stop.entryTile, { junctions });
        if (!found) {
          return {
            ok: false,
            alert: `No road path from (${vehicle.tile.x},${vehicle.tile.y}) to stop ${stop.id}.`,
          };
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

  const serve = (vehicle: VehicleState, stopId: number, order: Readonly<RouteOrder>): void => {
    const runtime = runtimes.get(stopId);
    if (!runtime) throw new Error(`No runtime for stop ${stopId}.`);
    const unit = vehicle.units[0];
    if (!unit) throw new Error(`Truck ${vehicle.id} has no unit.`);
    const amount = unit.cargo?.amount ?? 0;
    const hold = {
      cargoId: unit.cargo?.typeId ?? null,
      amount,
      free: Math.max(0, TRUCK_CAPACITY - amount),
      accepts: null,
    };
    const goods: StopGoods =
      runtime.role === 'source'
        ? { unload: [], available: runtime.available > 0 ? { [CARGO_ID]: runtime.available } : {} }
        : { unload: [{ cargoId: CARGO_ID, room: null }], available: {} };
    const result = executeOrderService(order, { holds: [hold] }, goods, {
      dwellTicks: SERVICE_DWELL_TICKS,
    });
    if (!result.ok) {
      throw new Error(
        `Stop service failed for truck ${vehicle.id} at stop ${stopId}: ${result.errors.join(' ')}`,
      );
    }
    const execution = result.execution;
    const nextHold = execution.holds[0];
    if (!nextHold) throw new Error(`Order service lost the hold for truck ${vehicle.id}.`);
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

    const revenue = unloaded * REVENUE_PER_UNIT;
    recordDeliveryIncome(state, {
      amount: revenue,
      refId: vehicle.id,
      note: `Delivery at ${stopsByStopId.get(stopId)?.label ?? `stop ${stopId}`}`,
    });
    recordRunningCost(state, {
      amount: RUNNING_COST_PER_DELIVERY,
      refId: vehicle.id,
      note: 'Trip running cost',
    });
    vehicle.incomeTotal += revenue;
    vehicle.runningCostTotal += RUNNING_COST_PER_DELIVERY;
    vehicle.trips += 1;

    deliveredUnitsTotal += unloaded;
    deliveryCount += 1;
    const truckIndex = vehicleIndexById.get(vehicle.id);
    if (truckIndex === undefined) throw new Error(`Unknown truck ${vehicle.id}.`);
    deliveredUnitsByTruck[truckIndex] = (deliveredUnitsByTruck[truckIndex] ?? 0) + unloaded;
    currentGapByTruck[truckIndex] = 0;
  };

  const startBayService = (vehicle: VehicleState, stopId: number, order: Readonly<RouteOrder>): void => {
    const begin = beginService(state, stopId, vehicle.id);
    if (!begin.ok) {
      throw new Error(`beginService failed for truck ${vehicle.id} at stop ${stopId}: ${begin.error}`);
    }
    serve(vehicle, stopId, order);
  };

  const stopService: StopService = {
    arrive(request: StopArrivalRequest): StopArrivalOutcome {
      const { vehicle, order, stop } = request;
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
      const session = sessions.get(vehicle.id);
      if (!session || session.stopId !== stop.id) {
        // A vehicle that dwells without a queue session must not stay forever.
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
        // Reset one dwell tick so the state machine checks this waiting truck again next tick.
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
  const options: StateMachineOptions = {
    handlers: { truck: handler },
    ticksPerSecond: SETTINGS.ticksPerSecond,
    stopService,
  };

  const yearMaxWaiting = new Array<number>(SOAK_YEARS).fill(0);
  const durations = new Array<number>(SOAK_TICKS).fill(0);
  let maxQueueEntries = 0;
  let maxWaitingTotal = 0;
  let maxWaitingPerStop = 0;
  let deadlockChecks = 0;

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

    tickFleet(fleet.vehicles, fleet, machines, world, options);

    for (let index = 0; index < TRUCK_COUNT; index++) {
      const gap = (currentGapByTruck[index] ?? 0) + 1;
      currentGapByTruck[index] = gap;
      if (gap > (maxGapByTruck[index] ?? 0)) maxGapByTruck[index] = gap;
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
        throw new Error(
          `Unbounded queue growth at tick ${tick}: ${entries.length} queue entries for ${TRUCK_COUNT} trucks.`,
        );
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

    durations[tick] = performance.now() - tickStarted;
  }

  const alerts = listFleetAlerts(fleet);
  for (let index = 0; index < TRUCK_COUNT; index++) {
    const vehicle = fleet.vehicles[index]!;
    const delivered = deliveredUnitsByTruck[index] ?? 0;
    const gap = maxGapByTruck[index] ?? 0;
    if (delivered <= 0) {
      throw new Error(`Truck ${vehicle.id} (${vehicle.name}) delivered nothing in the soak.`);
    }
    if (gap > stuckTickLimit) {
      throw new Error(
        `Truck ${vehicle.id} (${vehicle.name}) was stuck for ${gap} ticks without a delivery (limit ${stuckTickLimit}).`,
      );
    }
    if (vehicle.alert !== null && vehicle.alert.trim().length > 0) {
      throw new Error(`Truck ${vehicle.id} (${vehicle.name}) has an alert: ${vehicle.alert}`);
    }
  }

  const sorted = [...durations].sort((a, b) => a - b);
  let total = 0;
  for (const duration of durations) total += duration;
  const timing: TickTiming = {
    samples: SOAK_TICKS,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: total / SOAK_TICKS,
  };

  return {
    state,
    fleet,
    routes,
    groups,
    openingCash,
    deliveredUnits: deliveredUnitsTotal,
    deliveryCount,
    deliveredUnitsByTruck,
    maxTicksWithoutDelivery: maxGapByTruck,
    deadlockChecks,
    maxQueueEntries,
    maxWaitingTotal,
    maxWaitingPerStop,
    yearMaxWaiting,
    alertCount: alerts.length,
    timing,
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

describe('QA-003 fleet and route soak', () => {
  test('150 trucks on 5 routes run 5 game years headless without stuck trucks and reconcile with the ledger', () => {
    const result = runFleetSoak(MAX_TICKS_WITHOUT_DELIVERY);
    const { state, fleet, routes, groups, openingCash } = result;

    // Scale and activity.
    expect(fleet.vehicles.length).toBe(TRUCK_COUNT);
    expect(routes.length).toBe(ROUTE_COUNT);
    expect(groups.length).toBe(2);
    expect(result.deliveryCount).toBeGreaterThan(TRUCK_COUNT * 50);
    expect(result.deliveredUnits).toBeGreaterThan(0);
    expect(result.alertCount).toBe(0);

    // Every truck stays active and delivers, with a bounded gap between deliveries.
    expect(result.deliveredUnitsByTruck.length).toBe(TRUCK_COUNT);
    for (let index = 0; index < TRUCK_COUNT; index++) {
      const vehicle = fleet.vehicles[index]!;
      expect(result.deliveredUnitsByTruck[index] ?? 0, `${vehicle.name} units`).toBeGreaterThan(0);
      expect(result.maxTicksWithoutDelivery[index] ?? 0, `${vehicle.name} gap`).toBeLessThanOrEqual(
        MAX_TICKS_WITHOUT_DELIVERY,
      );
    }
    expect(result.deadlockChecks).toBe(Math.ceil(SOAK_TICKS / CHECK_INTERVAL_TICKS));

    // Queues stay bounded and stable across the five game years.
    expect(result.maxQueueEntries).toBeLessThanOrEqual(MAX_QUEUE_ENTRIES);
    expect(result.maxWaitingTotal).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    expect(result.maxWaitingPerStop).toBeLessThanOrEqual(MAX_WAITING_PER_STOP);
    expect(result.yearMaxWaiting.length).toBe(SOAK_YEARS);
    const firstYear = Math.max(1, result.yearMaxWaiting[0] ?? 0);
    const lastYear = result.yearMaxWaiting[SOAK_YEARS - 1] ?? 0;
    for (const yearMax of result.yearMaxWaiting) {
      expect(yearMax).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    }
    expect(lastYear).toBeLessThanOrEqual(firstYear + 2);

    // Ledger integrity: valid entries, cash reconciliation and route attribution.
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    const totals: LedgerTotals = ledgerTotals(state.ledger);
    expect(totals.count).toBe(result.deliveryCount * 2);
    expect(totals.income).toBe(result.deliveredUnits * REVENUE_PER_UNIT);
    expect(totals.expenses).toBe(result.deliveryCount * RUNNING_COST_PER_DELIVERY);
    expect(totals.net).toBe(totals.income - totals.expenses);
    const cash = reconcileCash(state.ledger, openingCash, state.money);
    expect(cash.balanced).toBe(true);
    expect(cash.difference).toBe(0);
    expect(state.money).toBe(openingCash + totals.net);
    expect(state.ledger.filter((entry) => entry.category === 'delivery').length).toBe(
      result.deliveryCount,
    );
    expect(state.ledger.filter((entry) => entry.category === 'running_cost').length).toBe(
      result.deliveryCount,
    );

    // Route totals: every ledger line is attributed to the truck's route.
    const { totalsByRoute, unassigned } = computeRouteTotals(fleet, state.ledger);
    expect(unassigned).toEqual({ count: 0, income: 0, cost: 0, net: 0 });
    expect(totalsByRoute.size).toBe(ROUTE_COUNT);
    let routeIncome = 0;
    let routeCost = 0;
    let routeCount = 0;
    for (const route of routes) {
      const routeTotal = totalsByRoute.get(route.id);
      expect(routeTotal, route.name).toBeDefined();
      if (!routeTotal) continue;
      expect(routeTotal.income, `${route.name} income`).toBeGreaterThan(0);
      expect(routeTotal.cost, `${route.name} cost`).toBeGreaterThan(0);
      expect(routeTotal.net, `${route.name} net`).toBe(routeTotal.income - routeTotal.cost);
      routeIncome += routeTotal.income;
      routeCost += routeTotal.cost;
      routeCount += routeTotal.count;
    }
    expect(roundCents(routeIncome)).toBe(totals.income);
    expect(roundCents(routeCost)).toBe(totals.expenses);
    expect(routeCount).toBe(totals.count);

    // Fleet summaries read from the same truck totals as the ledger route totals.
    const summaries = summarizeRoutes(fleet);
    expect(summaries.length).toBe(ROUTE_COUNT);
    for (const summary of summaries) {
      const routeTotal = totalsByRoute.get(summary.routeId);
      expect(routeTotal).toBeDefined();
      if (!routeTotal) continue;
      expect(summary.vehicleCount, `${summary.name} trucks`).toBe(TRUCKS_PER_ROUTE);
      expect(summary.incomeTotal, `${summary.name} summary income`).toBe(routeTotal.income);
      expect(summary.runningCostTotal, `${summary.name} summary cost`).toBe(routeTotal.cost);
      expect(summary.netTotal, `${summary.name} summary net`).toBe(routeTotal.net);
    }

    // Group totals: both groups hold truck routes only and together cover every truck once.
    const [north, south] = groups as [RouteGroup, RouteGroup];
    const northInfo = computeGroupTotals(fleet, north, state.ledger);
    const southInfo = computeGroupTotals(fleet, south, state.ledger);
    expect(northInfo.memberRoutes.map((route) => route.id)).toEqual([routes[0]!.id, routes[1]!.id]);
    expect(northInfo.memberVehicles.length).toBe(TRUCKS_PER_ROUTE * 3);
    expect(southInfo.memberRoutes.map((route) => route.id)).toEqual([routes[3]!.id, routes[4]!.id]);
    expect(southInfo.memberVehicles.length).toBe(TRUCKS_PER_ROUTE * 2);
    expect(getGroupRoutes(fleet, north.id).length).toBe(2);
    expect(getGroupVehicles(fleet, north.id).length).toBe(TRUCKS_PER_ROUTE);
    expect(getGroupTransportKinds(fleet, north.id)).toEqual(['truck']);
    expect(getGroupTransportKinds(fleet, south.id)).toEqual(['truck']);
    const northIds = new Set(northInfo.memberVehicles.map((vehicle) => vehicle.id));
    const southIds = new Set(southInfo.memberVehicles.map((vehicle) => vehicle.id));
    for (const id of northIds) expect(southIds.has(id), `truck ${id} in both groups`).toBe(false);
    expect(northIds.size + southIds.size).toBe(TRUCK_COUNT);

    // North totals equal routes 1-3 (routes 1-2 plus direct route 3 trucks) and match the ledger.
    const northTotals = { count: 0, income: 0, cost: 0, net: 0 };
    const northRouteTotals = routes.slice(0, 3).map((route) => totalsByRoute.get(route.id)!);
    expectTotalsEqual(
      northInfo.totals,
      {
        count: northRouteTotals.reduce((sum, total) => sum + total.count, 0),
        income: northRouteTotals.reduce((sum, total) => sum + total.income, 0),
        cost: northRouteTotals.reduce((sum, total) => sum + total.cost, 0),
        net: northRouteTotals.reduce((sum, total) => sum + total.net, 0),
      },
      'north group vs routes 1-3',
    );
    const southRouteTotals = routes.slice(3).map((route) => totalsByRoute.get(route.id)!);
    expectTotalsEqual(
      southInfo.totals,
      {
        count: southRouteTotals.reduce((sum, total) => sum + total.count, 0),
        income: southRouteTotals.reduce((sum, total) => sum + total.income, 0),
        cost: southRouteTotals.reduce((sum, total) => sum + total.cost, 0),
        net: southRouteTotals.reduce((sum, total) => sum + total.net, 0),
      },
      'south group vs routes 4-5',
    );
    northTotals.count = northInfo.totals.count + southInfo.totals.count;
    northTotals.income = roundCents(northInfo.totals.income + southInfo.totals.income);
    northTotals.cost = roundCents(northInfo.totals.cost + southInfo.totals.cost);
    northTotals.net = roundCents(northInfo.totals.net + southInfo.totals.net);
    expectTotalsEqual(
      northTotals,
      { count: totals.count, income: totals.income, cost: totals.expenses, net: totals.net },
      'groups vs ledger',
    );

    // Performance report: timing stats stay finite and the report verdict matches the
    // measured p95. The 60 fps frame target is a benchmark budget, not a gate assertion:
    // a busy machine must not fail this test. Keep a generous stall ceiling instead.
    const { timing } = result;
    expect(timing.samples).toBe(SOAK_TICKS);
    expect(timing.p50Ms).toBeGreaterThanOrEqual(0);
    expect(timing.p95Ms).toBeGreaterThanOrEqual(timing.p50Ms);
    expect(timing.maxMs).toBeGreaterThanOrEqual(timing.p95Ms);
    expect(timing.meanMs).toBeGreaterThanOrEqual(0);
    expect(timing.meanMs).toBeLessThanOrEqual(timing.maxMs + 1e-9);
    expect(Number.isFinite(timing.p95Ms)).toBe(true);
    expect(timing.p95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    const report = formatSoakReport(result);
    const verdict = timing.p95Ms <= FRAME_TARGET_MS ? 'PASS' : 'FAIL';
    expect(report).toContain('tick p95');
    expect(report).toContain('frame target');
    expect(report).toContain(`frame target ${FRAME_TARGET_MS.toFixed(2)} ms (${FRAME_TARGET_FPS} fps): ${verdict}`);
    console.log(report);
  }, 120_000);
});
