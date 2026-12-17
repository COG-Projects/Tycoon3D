import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import { executeOrderService, type StopGoods } from '../../../src/sim/fleet/orders';
import { addVehicle, createFleetState } from '../../../src/sim/fleet/state';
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
} from '../../../src/sim/fleet/stateMachine';
import type { VehicleState } from '../../../src/sim/fleet/types';
import { createCongestionModel, type CongestionModel } from '../../../src/sim/roads/congestion';
import { createFlowTracker } from '../../../src/sim/roads/flow';
import { createRoadGraph, type RoadGraph } from '../../../src/sim/roads/graph';
import { findJunctionPath } from '../../../src/sim/roads/junctions';
import {
  beginService,
  detectStopQueueDeadlocks,
  readStopQueue,
  releaseBay,
  requestBay,
} from '../../../src/sim/roads/queues';
import { placeStop, type StopPlacementResult } from '../../../src/sim/roads/stops';
import type { Route, RouteOrder } from '../../../src/sim/routes/types';
import type { GameState, TileCoord } from '../../../src/sim/types';

// RD-015 traffic soak and deadlock tests.
//
// A self-contained simulation loop over the existing systems modules:
// - RD-008 multi-bay truck stops on a 16 x 16 road network with 9 junctions.
// - RD-009 bay reservation queues (requestBay / beginService / releaseBay) and deadlock checks.
// - FLT-003 fleet state machine (tickFleet) with a junction-aware truck movement handler.
// - FLT-004 order service (executeOrderService) for loading at sources and unloading at sinks.
// - RD-011 flow tracker and RD-013 congestion model feeding delay ticks into the truck handler.
//
// 50 trucks (25 per route) run 5 game years (36,500 ticks at 10 ticks/sec, 20 ticks/day).
// The soak fails on a queue deadlock, a queue entry leak, unbounded waiting lines, or a truck
// that stops delivering without a clear alert.

const MAP_SIZE = 16;
const ROAD_LINES = [3, 8, 13] as const;
const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const TICKS_PER_YEAR = 365 * TICKS_PER_DAY;
const SOAK_YEARS = 5;
const SOAK_TICKS = TICKS_PER_YEAR * SOAK_YEARS;

const TRUCK_COUNT = 50;
const TRUCKS_PER_ROUTE = TRUCK_COUNT / 2;
const TRUCK_TYPE_ID = 'small_truck';
const CARGO_ID = 'grain';

// Flow edge capacity of 2 means one truck-tick on an edge is busy and two are jammed.
const FLOW_EDGE_CAPACITY = 2;
// A 12-tick service keeps the 1-bay sink busy and builds short waiting lines in front of it.
const SERVICE_DWELL_TICKS = 12;
const SOURCE_REFILL_PER_TICK = 20;
const SOURCE_CAP = 200;

const MAX_QUEUE_ENTRIES = TRUCK_COUNT;
const MAX_WAITING_PER_STOP = TRUCKS_PER_ROUTE;
const MAX_WAITING_TOTAL = TRUCK_COUNT;
// Normal soak results top out near 474 ticks between deliveries.
const MAX_TICKS_WITHOUT_DELIVERY = 1000;

const SMALL_TRUCK = STAGE1_VEHICLE_TYPES.find((type) => type.id === TRUCK_TYPE_ID);
if (!SMALL_TRUCK) throw new Error(`Missing vehicle type ${TRUCK_TYPE_ID}.`);
const TRUCK_CAPACITY = SMALL_TRUCK.capacity;
const TRUCK_SPEED = SMALL_TRUCK.speedTilesPerSec;

type OrientationId = 0 | 1 | 2 | 3;
type StopRole = 'source' | 'sink';

interface PlacedStop {
  readonly id: number;
  readonly tile: TileCoord;
  readonly entry: TileCoord;
  readonly exit: TileCoord;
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

interface SoakSummary {
  readonly ticks: number;
  readonly deliveredUnits: number;
  readonly deliveredByVehicle: ReadonlyMap<number, number>;
  readonly maxTicksWithoutDelivery: ReadonlyMap<number, number>;
  readonly maxQueueEntries: number;
  readonly maxWaitingTotal: number;
  readonly maxWaitingPerStop: number;
  readonly yearMaxWaiting: readonly number[];
  readonly maxCongestedEdges: number;
  readonly maxJammedEdges: number;
  readonly delayedEdgeEntries: number;
  readonly heldTicks: number;
  readonly deadlockChecks: number;
  readonly finalAlerts: ReadonlyMap<number, string>;
}

function makeWorldState(): { state: GameState; heights: number[]; roads: boolean[] } {
  const heights = new Array<number>(MAP_SIZE * MAP_SIZE).fill(1);
  const roads = new Array<boolean>(MAP_SIZE * MAP_SIZE).fill(false);
  for (const line of ROAD_LINES) {
    for (let t = 3; t <= 13; t++) {
      roads[t * MAP_SIZE + line] = true; // Vertical road at x = line.
      roads[line * MAP_SIZE + t] = true; // Horizontal road at y = line.
    }
  }
  const state = { mapSize: MAP_SIZE, heights, roads, nextId: 1 } as unknown as GameState;
  return { state, heights, roads };
}

function placeTruckStop(
  state: GameState,
  x: number,
  y: number,
  orientation: OrientationId,
  bays: number,
  label: string,
): PlacedStop {
  const result: StopPlacementResult = placeStop(state, {
    kind: 'truck_stop',
    tile: { x, y },
    orientation,
    bays,
  });
  if (!result.ok || !result.stop) throw new Error(result.error ?? `${label} placement failed.`);
  const stop = result.stop;
  return {
    id: stop.id,
    tile: { x: stop.tile.x, y: stop.tile.y },
    entry: { x: stop.entry.x, y: stop.entry.y },
    exit: { x: stop.exit.x, y: stop.exit.y },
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

function runTrafficSoak(stuckTickLimit: number): SoakSummary {
  const { state, heights, roads } = makeWorldState();

  // Four truck stops next to different road lines:
  // A: source at (4,7) facing south -> entry (4,8); B: sink at (12,12) facing east -> entry (13,12).
  // C: source at (9,4) facing west -> entry (8,4); D: sink at (4,9) facing west -> entry (3,9).
  const sourceA = placeTruckStop(state, 4, 7, 2, 2, 'Source A');
  const sinkB = placeTruckStop(state, 12, 12, 1, 1, 'Sink B');
  const sourceC = placeTruckStop(state, 9, 4, 3, 2, 'Source C');
  const sinkD = placeTruckStop(state, 4, 9, 3, 2, 'Sink D');
  const allStops = [sourceA, sinkB, sourceC, sinkD];

  let nextId = state.nextId;
  const allocateId = (): number => {
    const id = nextId;
    nextId += 1;
    return id;
  };

  const worldStops: StopInfo[] = allStops.map((stop) => ({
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
  const route1: Route = {
    id: allocateId(),
    name: 'Route 1: Source A to Sink B',
    transport: 'truck',
    orders: [makeOrder(allocateId(), sourceA), makeOrder(allocateId(), sinkB)],
    groupId: null,
  };
  const route2: Route = {
    id: allocateId(),
    name: 'Route 2: Source C to Sink D',
    transport: 'truck',
    orders: [makeOrder(allocateId(), sourceC), makeOrder(allocateId(), sinkD)],
    groupId: null,
  };
  fleet.routes.push(route1, route2);

  const roadTiles: TileCoord[] = [];
  for (let y = 0; y < MAP_SIZE; y++) {
    for (let x = 0; x < MAP_SIZE; x++) {
      if (roads[y * MAP_SIZE + x]) roadTiles.push({ x, y });
    }
  }

  for (let i = 0; i < TRUCK_COUNT; i++) {
    const route = i < TRUCKS_PER_ROUTE ? route1 : route2;
    const offset = i < TRUCKS_PER_ROUTE ? 0 : 17;
    const start = roadTiles[(i * 11 + offset) % roadTiles.length];
    // Half start toward the source and half toward the sink to spread traffic and queues.
    addVehicle(
      fleet,
      {
        name: `Truck ${i + 1}`,
        transport: 'truck',
        typeId: TRUCK_TYPE_ID,
        routeId: route.id,
        tile: { x: start.x, y: start.y },
        currentOrder: i % 2,
      },
      allocateId,
    );
  }

  const runtimes = new Map<number, StopRuntime>();
  for (const stop of [sourceA, sourceC]) {
    runtimes.set(stop.id, { stopId: stop.id, role: 'source', available: SOURCE_CAP, delivered: 0 });
  }
  for (const stop of [sinkB, sinkD]) {
    runtimes.set(stop.id, { stopId: stop.id, role: 'sink', available: 0, delivered: 0 });
  }

  const sessions = new Map<number, VehicleSession>();
  const stopReleaseVersion = new Map<number, number>();
  for (const stop of allStops) stopReleaseVersion.set(stop.id, 0);

  const deliveredByVehicle = new Map<number, number>();
  const ticksSinceDelivery = new Map<number, number>();
  const maxTicksWithoutDelivery = new Map<number, number>();
  for (const vehicle of fleet.vehicles) {
    deliveredByVehicle.set(vehicle.id, 0);
    ticksSinceDelivery.set(vehicle.id, 0);
    maxTicksWithoutDelivery.set(vehicle.id, 0);
  }

  const graph: RoadGraph = createRoadGraph({
    state: { mapSize: MAP_SIZE, heights, roads },
    graphVersion: 0,
  });
  const pathCache = new Map<string, readonly TileCoord[]>();
  const flow = createFlowTracker({ mapSize: MAP_SIZE, edgeCapacity: FLOW_EDGE_CAPACITY });
  const congestion: CongestionModel = createCongestionModel({ edgeCapacity: FLOW_EDGE_CAPACITY });
  const edgeHolds = new Map<number, { edge: string; ticks: number }>();

  let currentTick = 0;
  let deliveredUnits = 0;
  let delayedEdgeEntries = 0;
  let heldTicks = 0;

  const heldResult = (vehicle: VehicleState, from: TileCoord, to: TileCoord): DriveResult => ({
    progress: vehicle.progress,
    pathIndex: vehicle.pathIndex,
    tile: { x: from.x, y: from.y },
    lastDir: { dx: to.x - from.x, dy: to.y - from.y },
    arrived: false,
  });

  const handler: MovementHandler = {
    transport: 'truck',

    planLeg(request: PlanLegRequest): PlanLegResult {
      const { vehicle, stop } = request;
      const key = `${vehicle.tile.x},${vehicle.tile.y}>${stop.entryTile.x},${stop.entryTile.y}`;
      let path = pathCache.get(key);
      if (!path) {
        const found = findJunctionPath(graph, vehicle.tile, stop.entryTile);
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

      const from = path[pathIndex];
      const to = path[pathIndex + 1];
      const fromIndex = from.y * MAP_SIZE + from.x;
      const toIndex = to.y * MAP_SIZE + to.x;
      const edge = `${fromIndex}>${toIndex}`;
      const previous = edgeHolds.get(vehicle.id);
      if (previous && previous.edge === edge) {
        if (previous.ticks > 0) {
          edgeHolds.set(vehicle.id, { edge, ticks: previous.ticks - 1 });
          heldTicks += 1;
          return heldResult(vehicle, from, to);
        }
      } else {
        const delay = congestion.getDelayTicks(fromIndex, toIndex);
        if (delay > 0) {
          edgeHolds.set(vehicle.id, { edge, ticks: delay - 1 });
          delayedEdgeEntries += 1;
          heldTicks += 1;
          return heldResult(vehicle, from, to);
        }
        edgeHolds.set(vehicle.id, { edge, ticks: 0 });
      }

      const step = TRUCK_SPEED / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = vehicle.progress + step;
      let index = pathIndex;
      let guard = 0;
      while (progress >= 1 && guard < 256) {
        guard += 1;
        progress -= 1;
        if (index >= n - 2) {
          edgeHolds.delete(vehicle.id);
          const last = path[n - 1];
          const before = path[n - 2];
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
      const current = path[index];
      const next = path[index + 1];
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
    } else {
      const unloaded = execution.unloaded.reduce((sum, move) => sum + move.amount, 0);
      runtime.delivered += unloaded;
      if (unloaded > 0) {
        deliveredUnits += unloaded;
        deliveredByVehicle.set(vehicle.id, (deliveredByVehicle.get(vehicle.id) ?? 0) + unloaded);
        ticksSinceDelivery.set(vehicle.id, 0);
      }
    }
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

  const perStopMaxWaiting = new Map<number, number>();
  for (const stop of allStops) perStopMaxWaiting.set(stop.id, 0);
  const yearMaxWaiting = new Array<number>(SOAK_YEARS).fill(0);
  let maxQueueEntries = 0;
  let maxWaitingTotal = 0;
  let maxWaitingPerStop = 0;
  let maxCongestedEdges = 0;
  let maxJammedEdges = 0;
  let deadlockChecks = 0;

  for (let tick = 0; tick < SOAK_TICKS; tick++) {
    currentTick = tick;

    for (const runtime of runtimes.values()) {
      if (runtime.role === 'source') {
        runtime.available = Math.min(SOURCE_CAP, runtime.available + SOURCE_REFILL_PER_TICK);
      }
    }

    flow.beginTick(tick);
    for (const vehicle of fleet.vehicles) {
      if (vehicle.status !== 'driving') continue;
      const path = vehicle.path;
      const index = vehicle.pathIndex;
      if (path.length >= 2 && index >= 0 && index < path.length - 1) {
        const from = path[index];
        const to = path[index + 1];
        flow.recordEdgeTrip(from.y * MAP_SIZE + from.x, to.y * MAP_SIZE + to.x);
      }
    }
    const flowSnapshot = flow.snapshot();
    congestion.loadFlow(flowSnapshot);
    if (flowSnapshot.congestedEdges > maxCongestedEdges) maxCongestedEdges = flowSnapshot.congestedEdges;
    let jammedNow = 0;
    for (const edge of flowSnapshot.edges) {
      if (edge.hint === 'jammed') jammedNow += 1;
    }
    if (jammedNow > maxJammedEdges) maxJammedEdges = jammedNow;

    tickFleet(fleet.vehicles, fleet, machines, world, options);

    for (const vehicle of fleet.vehicles) {
      const gap = (ticksSinceDelivery.get(vehicle.id) ?? 0) + 1;
      ticksSinceDelivery.set(vehicle.id, gap);
      if (gap > (maxTicksWithoutDelivery.get(vehicle.id) ?? 0)) {
        maxTicksWithoutDelivery.set(vehicle.id, gap);
      }
    }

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
      throw new Error(`Unbounded waiting line at tick ${tick}: ${waitingTotal} vehicles wait at once.`);
    }
    for (const [stopId, count] of waitingNow) {
      if (count > MAX_WAITING_PER_STOP) {
        throw new Error(`Unbounded queue at stop ${stopId} at tick ${tick}: ${count} waiting trucks.`);
      }
      if (count > (perStopMaxWaiting.get(stopId) ?? 0)) perStopMaxWaiting.set(stopId, count);
      if (count > maxWaitingPerStop) maxWaitingPerStop = count;
    }
    const year = Math.floor(tick / TICKS_PER_YEAR);
    if (waitingTotal > yearMaxWaiting[year]) yearMaxWaiting[year] = waitingTotal;
  }

  const finalAlerts = new Map<number, string>();
  for (const vehicle of fleet.vehicles) {
    const delivered = deliveredByVehicle.get(vehicle.id) ?? 0;
    const alert = typeof vehicle.alert === 'string' ? vehicle.alert.trim() : '';
    if (alert.length > 0) {
      finalAlerts.set(vehicle.id, alert);
    } else if (delivered <= 0) {
      throw new Error(`Truck ${vehicle.id} delivered nothing and has no alert.`);
    }
    const maxGap = maxTicksWithoutDelivery.get(vehicle.id) ?? 0;
    if (maxGap > stuckTickLimit) {
      throw new Error(
        `Truck ${vehicle.id} was stuck for ${maxGap} ticks without a delivery (limit ${stuckTickLimit}).`,
      );
    }
  }

  return {
    ticks: SOAK_TICKS,
    deliveredUnits,
    deliveredByVehicle,
    maxTicksWithoutDelivery,
    maxQueueEntries,
    maxWaitingTotal,
    maxWaitingPerStop,
    yearMaxWaiting,
    maxCongestedEdges,
    maxJammedEdges,
    delayedEdgeEntries,
    heldTicks,
    deadlockChecks,
    finalAlerts,
  };
}

describe('RD-015 traffic soak', () => {
  test('50 trucks run 5 game years on a multi-junction network without deadlock', () => {
    const summary = runTrafficSoak(MAX_TICKS_WITHOUT_DELIVERY);

    expect(summary.ticks).toBe(SOAK_TICKS);
    expect(summary.deadlockChecks).toBe(SOAK_TICKS);
    expect(summary.deliveredUnits).toBeGreaterThan(0);

    // Every truck stays active and delivers cargo, or reports a clear alert.
    expect(summary.deliveredByVehicle.size).toBe(TRUCK_COUNT);
    for (const [vehicleId, delivered] of summary.deliveredByVehicle) {
      const alert = summary.finalAlerts.get(vehicleId);
      expect(delivered > 0 || (typeof alert === 'string' && alert.length > 0)).toBe(true);
      expect(delivered).toBeGreaterThan(0);
    }
    for (const [vehicleId, maxGap] of summary.maxTicksWithoutDelivery) {
      expect(maxGap, `truck ${vehicleId} gap`).toBeLessThanOrEqual(MAX_TICKS_WITHOUT_DELIVERY);
    }
    expect(summary.finalAlerts.size).toBe(0);

    // Queues stay bounded and do not grow without limit across the years.
    expect(summary.maxQueueEntries).toBeLessThanOrEqual(MAX_QUEUE_ENTRIES);
    expect(summary.maxWaitingTotal).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    expect(summary.maxWaitingPerStop).toBeLessThanOrEqual(MAX_WAITING_PER_STOP);
    expect(summary.yearMaxWaiting.length).toBe(SOAK_YEARS);
    const firstYear = Math.max(1, summary.yearMaxWaiting[0] ?? 0);
    const lastYear = summary.yearMaxWaiting[SOAK_YEARS - 1] ?? 0;
    for (const yearMax of summary.yearMaxWaiting) {
      expect(yearMax).toBeLessThanOrEqual(MAX_WAITING_TOTAL);
    }
    expect(lastYear).toBeLessThanOrEqual(firstYear + 2);

    // Traffic flow and congestion delays are exercised during the soak.
    expect(summary.maxCongestedEdges).toBeGreaterThan(0);
    expect(summary.maxJammedEdges).toBeGreaterThan(0);
    expect(summary.delayedEdgeEntries).toBeGreaterThan(0);
    expect(summary.heldTicks).toBeGreaterThan(0);
  }, 30_000);
});
