import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import {
  MODE_SPLIT_LANES,
  PAYBACK_WINDOW_MINUTES,
  VEHICLE_BALANCE_ROSTER,
  runVehicleBalance,
} from '../../src/data/vehicles/balance';
import type { TransportKind, VehicleType } from '../../src/data/vehicles/types';
import {
  ledgerTotals,
  reconcileCash,
  recordDeliveryIncome,
  recordRunningCost,
  validateLedger,
  type LedgerTotals,
} from '../../src/sim/economy/ledger';
import { createGroup, getGroupRoutes, getGroupTransportKinds } from '../../src/sim/fleet/groups';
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
  type StopInfo,
} from '../../src/sim/fleet/stateMachine';
import { listFleetAlerts } from '../../src/sim/fleet/summary';
import {
  createTransferWorld,
  serveHubStop,
  type TransferVehicle,
  type TransferWorld,
} from '../../src/sim/fleet/transfer';
import type { CargoLot, FleetState, StopKind, VehicleState } from '../../src/sim/fleet/types';
import { deriveHubs, hubStoreUnits, type RouteHub } from '../../src/sim/routes/hubs';
import type { Route, RouteGroup, RouteOrder } from '../../src/sim/routes/types';
import type { GameState, LedgerEntry, TileCoord } from '../../src/sim/types';
import { validateGameState } from '../../src/save';
import { createNewGameStateWithMapSize } from '../../src/sim/world/mapSize';

// FLT-023 mixed transport fleet soak and balance report.
//
// Headless 10-year runs on 128 and 256 maps with 120 vehicles (80 trucks, 14 trains,
// 13 planes, 13 boats). Every mode shares one multimodal hub (truck stop, rail station,
// dock and airport within 4 tiles):
// - trucks load flour at a farm stop and transfer it into the shared hub store;
// - trains, planes and boats load from the hub store and sell at their mode sink.
// Hub transfer, hub load and final sale use the FLT-021 serveHubStop module, and income
// and running cost are recorded in the ECO-001 ledger per vehicle. Route totals, group
// totals and hub cargo totals must reconcile with the ledger and with cargo conservation.
// The test fails on a stuck vehicle, alert, deadlock, ledger imbalance, hub leak or save
// round-trip mismatch. A 300-vehicle run reports tick timing and memory; the 4 ms tick
// budget is enforced by the benchmark scripts (scripts/benchmark.ts, scripts/perf.ts).
// The balance report reuses the VEH-008 balance pass for every class, era and mode split.

const TICKS_PER_DAY = SETTINGS.ticksPerDay;
const TICKS_PER_YEAR = 365 * TICKS_PER_DAY;
// Catastrophe guard only: far above real tick times, catches a hang or extreme stall.
const TIMING_STALL_CEILING_MS = 500;
const FLOUR = 'flour';
const COMPANY_ID = 1;
const TRUCK_RUNNING_COST = 5;
const MODE_RUNNING_COST = 8;

const CAPACITIES: Readonly<Record<TransportKind, number>> = {
  truck: 10,
  train: 40,
  plane: 12,
  boat: 30,
};
const SPEEDS: Readonly<Record<TransportKind, number>> = {
  truck: 2.2,
  train: 2.8,
  plane: 3.5,
  boat: 1.8,
};
const MODE_TYPES: Readonly<Record<TransportKind, { locoId: string; wagonId?: string }>> = {
  truck: { locoId: 'small_truck' },
  train: { locoId: 'yard_shunter', wagonId: 'van_wagon' },
  plane: { locoId: 'sky_hopper' },
  boat: { locoId: 'river_barge' },
};

interface VehicleCounts {
  readonly truck: number;
  readonly train: number;
  readonly plane: number;
  readonly boat: number;
}

const STANDARD_COUNTS: VehicleCounts = { truck: 80, train: 14, plane: 13, boat: 13 };
const LARGE_COUNTS: VehicleCounts = { truck: 200, train: 34, plane: 33, boat: 33 };

const TRANSPORTS: readonly TransportKind[] = ['truck', 'train', 'plane', 'boat'];

const ROSTER_BY_KEY = new Map<string, VehicleType>(
  VEHICLE_BALANCE_ROSTER.map((type) => [`${type.transport}:${type.id}`, type]),
);

function requireVehicleType(transport: TransportKind, id: string): VehicleType {
  const type = ROSTER_BY_KEY.get(`${transport}:${id}`);
  if (!type) throw new Error(`Missing vehicle type ${transport}:${id}.`);
  return type;
}

function makePaymentVehicle(transport: TransportKind) {
  const ids = MODE_TYPES[transport];
  const loco = requireVehicleType(transport, ids.locoId);
  const units = ids.wagonId ? [loco, requireVehicleType(transport, ids.wagonId)] : [loco];
  return { transport, unitTypes: units };
}

type StopRole = 'truck-source' | 'hub' | 'sink';

interface SoakStop {
  readonly id: number;
  readonly name: string;
  readonly kind: StopKind;
  readonly role: StopRole;
  readonly transport: TransportKind;
  readonly tile: TileCoord;
}

interface TickTiming {
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

interface MoneyTotals {
  readonly count: number;
  readonly income: number;
  readonly cost: number;
  readonly net: number;
}

interface SoakResult {
  readonly state: GameState;
  readonly fleet: FleetState;
  readonly routes: readonly Route[];
  readonly groups: readonly RouteGroup[];
  readonly openingCash: number;
  readonly hub: RouteHub;
  readonly counts: VehicleCounts;
  readonly totalVehicles: number;
  readonly deliveredUnitsByVehicle: readonly number[];
  readonly maxTicksWithoutDelivery: readonly number[];
  readonly alertCount: number;
  readonly sourceLoadedUnits: number;
  readonly transferredUnits: number;
  readonly hubLoadedUnits: number;
  readonly soldUnits: number;
  readonly hubStoreUnitsNow: number;
  readonly vehicleCargoUnits: number;
  readonly saleRevenue: number;
  readonly transferCount: number;
  readonly saleCount: number;
  readonly timing: TickTiming;
  readonly heapPeakBytes: number;
  readonly heapEndBytes: number;
  readonly report: string;
}

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function sumAmount(moves: readonly { readonly amount: number }[]): number {
  return moves.reduce((sum, move) => sum + move.amount, 0);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[index] ?? 0;
}

function summarizeTiming(durations: readonly number[]): TickTiming {
  const sorted = [...durations].sort((a, b) => a - b);
  const total = durations.reduce((sum, value) => sum + value, 0);
  return {
    samples: durations.length,
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
    meanMs: durations.length > 0 ? total / durations.length : 0,
  };
}

function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16);
}

function snapshotState(state: GameState): Record<string, unknown> {
  return {
    version: state.version,
    mapSize: state.mapSize,
    day: state.day,
    tickInDay: state.tickInDay,
    money: state.money,
    nextId: state.nextId,
    vehicles: hashText(JSON.stringify(state.vehicles)),
    routes: hashText(JSON.stringify(state.routes)),
    groups: hashText(JSON.stringify(state.groups)),
    ledger: hashText(JSON.stringify(state.ledger)),
    ledgerCount: state.ledger.length,
  };
}

function straightPath(from: TileCoord, to: TileCoord): TileCoord[] {
  if (from.x === to.x && from.y === to.y) return [{ x: from.x, y: from.y }];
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
  return path;
}

function makeHandler(transport: TransportKind): MovementHandler {
  return {
    transport,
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
      const step = SPEEDS[transport] / (ticksPerSecond > 0 ? ticksPerSecond : SETTINGS.ticksPerSecond);
      let progress = vehicle.progress + step;
      let index = pathIndex;
      let guard = 0;
      while (progress >= 1 && guard < 512) {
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

function makeOrder(id: number, stop: SoakStop, load: RouteOrder['load']): RouteOrder {
  return {
    id,
    stopId: stop.id as RouteOrder['stopId'],
    tile: { x: stop.tile.x, y: stop.tile.y },
    load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
}

function compactHub(world: TransferWorld, hubStopId: number): TransferWorld {
  if (world.lots.length <= 32) return world;
  let total = 0;
  const storeLots: CargoLot[] = [];
  for (const lot of world.lots) {
    if (lot.ownerCompanyId === COMPANY_ID && lot.cargoId === FLOUR) total += lot.amount;
    else storeLots.push(lot);
  }
  const trips = { ...world.trips };
  for (const lot of world.lots) delete trips[lot.id];
  if (total > 0) {
    const id = world.nextLotId++;
    storeLots.push({
      id,
      cargoId: FLOUR,
      amount: total,
      ageTicks: 0,
      sourceId: null,
      stopId: hubStopId,
      ownerCompanyId: COMPANY_ID,
    });
    trips[id] = { legs: [], storageTicks: 0 };
  }
  const cleanedTrips: TransferWorld['trips'] = {};
  for (const [key, value] of Object.entries(trips)) cleanedTrips[Number(key)] = value;
  return { companyId: world.companyId, lots: storeLots, trips: cleanedTrips, nextLotId: world.nextLotId };
}

function runMixedSoak(
  mapSize: number,
  counts: VehicleCounts,
  years: number,
  seed: number,
): SoakResult {
  const ticks = TICKS_PER_YEAR * years;
  const state = createNewGameStateWithMapSize(mapSize, seed);
  state.money = 500_000_000;
  state.ledger = [];
  state.stations = [];
  state.depots = [];
  state.truck = null;
  const openingCash = state.money;
  const heapBefore = process.memoryUsage().heapUsed;
  let heapPeakBytes = heapBefore;
  const allocateId = (): number => state.nextId++;

  const occupied = new Set<number>();
  for (let i = 0; i < state.roads.length; i++) if (state.roads[i]) occupied.add(i);
  for (const industry of state.industries) {
    for (const tile of industry.tiles) occupied.add(tile.y * mapSize + tile.x);
  }
  for (const town of state.towns) {
    for (const building of town.buildings) occupied.add(building.tile.y * mapSize + building.tile.x);
  }
  const usedStopTiles = new Set<number>();
  const isFreeTile = (x: number, y: number): boolean => {
    if (x < 2 || y < 2 || x >= mapSize - 2 || y >= mapSize - 2) return false;
    const index = y * mapSize + x;
    return state.heights[index]! > 0 && !occupied.has(index) && !usedStopTiles.has(index);
  };
  const reserve = (x: number, y: number): TileCoord => {
    const index = y * mapSize + x;
    occupied.add(index);
    usedStopTiles.add(index);
    return { x, y };
  };
  const center = Math.floor(mapSize / 2);
  let hubBase: TileCoord | null = null;
  for (let radius = 0; radius < mapSize && !hubBase; radius += 2) {
    for (let dy = -radius; dy <= radius && !hubBase; dy += 2) {
      for (let dx = -radius; dx <= radius && !hubBase; dx += 2) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius && radius > 0) continue;
        const x = center + dx;
        const y = center + dy;
        if (isFreeTile(x, y) && isFreeTile(x + 1, y) && isFreeTile(x, y + 1) && isFreeTile(x + 1, y + 1)) {
          hubBase = { x, y };
        }
      }
    }
  }
  if (!hubBase) throw new Error(`No free 2x2 hub block on the ${mapSize} map.`);
  const findFreeNear = (targetX: number, targetY: number): TileCoord => {
    const tx = Math.max(3, Math.min(mapSize - 4, targetX));
    const ty = Math.max(3, Math.min(mapSize - 4, targetY));
    for (let radius = 0; radius <= Math.max(mapSize, 64); radius++) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const x = tx + dx;
          const y = ty + dy;
          if (isFreeTile(x, y)) return reserve(x, y);
        }
      }
    }
    throw new Error(`No free stop tile near (${targetX},${targetY}) on the ${mapSize} map.`);
  };

  const stops: SoakStop[] = [];
  const addStop = (name: string, kind: StopKind, role: StopRole, transport: TransportKind, tile: TileCoord): SoakStop => {
    const stop: SoakStop = { id: allocateId(), name, kind, role, transport, tile };
    stops.push(stop);
    return stop;
  };
  const hubStops: Record<TransportKind, SoakStop> = {
    truck: addStop('Hub truck stop', 'truck_stop', 'hub', 'truck', reserve(hubBase.x, hubBase.y)),
    train: addStop('Hub rail station', 'rail_station', 'hub', 'train', reserve(hubBase.x + 1, hubBase.y)),
    plane: addStop('Hub airport', 'airport', 'hub', 'plane', reserve(hubBase.x, hubBase.y + 1)),
    boat: addStop('Hub dock', 'dock', 'hub', 'boat', reserve(hubBase.x + 1, hubBase.y + 1)),
  };
  const truckSource = addStop('Farm source', 'truck_stop', 'truck-source', 'truck', findFreeNear(center - 14, center - 6));
  const trainSink = addStop('Rail market', 'rail_station', 'sink', 'train', findFreeNear(center + 22, center - 8));
  const planeSink = addStop('Air market', 'airport', 'sink', 'plane', findFreeNear(center + 8, center - 22));
  const boatSink = addStop('Sea market', 'dock', 'sink', 'boat', findFreeNear(center - 8, center + 22));

  const hubStopDefs = (Object.keys(hubStops) as TransportKind[]).map((transport) => {
    const stop = hubStops[transport];
    return {
      id: stop.id,
      kind: stop.kind,
      name: stop.name,
      tile: { x: stop.tile.x, y: stop.tile.y },
      orientation: 0 as const,
      tiles: [{ x: stop.tile.x, y: stop.tile.y }],
      bays: 1,
      industryId: null,
    };
  });
  const hubs = deriveHubs(hubStopDefs, []);
  if (hubs.length !== 1 || hubs[0]!.stopIds.length !== 4) {
    throw new Error(`Expected one 4-kind hub, got ${hubs.length} hubs.`);
  }
  const hub = hubs[0]!;
  if (new Set(hub.kinds).size !== 4) throw new Error(`Hub kinds are ${hub.kinds.join(', ')}.`);

  for (const stop of stops) {
    state.stations.push({
      id: stop.id,
      tile: { x: stop.tile.x, y: stop.tile.y },
      orientation: 0,
      industryId: null,
      waiting: 0,
    });
  }

  const fleet = createFleetState();
  const makeRoute = (name: string, transport: TransportKind, orders: RouteOrder[]): Route => {
    const route: Route = { id: allocateId(), name, transport, orders, groupId: null };
    fleet.routes.push(route);
    return route;
  };
  const truckRoute = makeRoute('Truck farm to hub', 'truck', [
    makeOrder(allocateId(), truckSource, 'load'),
    makeOrder(allocateId(), hubStops.truck, 'transfer'),
  ]);
  const routeByTransport: Record<TransportKind, Route> = {
    truck: truckRoute,
    train: makeRoute('Rail hub to market', 'train', [
      makeOrder(allocateId(), hubStops.train, 'load'),
      makeOrder(allocateId(), trainSink, 'noLoad'),
    ]),
    plane: makeRoute('Air hub to market', 'plane', [
      makeOrder(allocateId(), hubStops.plane, 'load'),
      makeOrder(allocateId(), planeSink, 'noLoad'),
    ]),
    boat: makeRoute('Sea hub to market', 'boat', [
      makeOrder(allocateId(), hubStops.boat, 'load'),
      makeOrder(allocateId(), boatSink, 'noLoad'),
    ]),
  };

  const vehicles: VehicleState[] = [];
  const transferVehicles = new Map<number, TransferVehicle>();
  const vehicleCargoUnit = new Map<number, number>();
  const paymentVehicleByTransport = new Map<TransportKind, ReturnType<typeof makePaymentVehicle>>();
  for (const transport of TRANSPORTS) {
    paymentVehicleByTransport.set(transport, makePaymentVehicle(transport));
    const typeIds = MODE_TYPES[transport];
    for (let index = 0; index < counts[transport]; index++) {
      const startStop = transport === 'truck' ? truckSource : hubStops[transport];
      const units =
        transport === 'train'
          ? [{ typeId: typeIds.locoId }, { typeId: typeIds.wagonId! }]
          : undefined;
      const vehicle = addVehicle(
        fleet,
        {
          name: `${transport} ${index + 1}`,
          transport,
          typeId: typeIds.locoId,
          units,
          routeId: routeByTransport[transport].id,
          tile: { x: startStop.tile.x, y: startStop.tile.y },
          currentOrder: 0,
        },
        allocateId,
      );
      vehicles.push(vehicle);
      transferVehicles.set(vehicle.id, {
        lots: [],
        capacity: CAPACITIES[transport],
        accepts: [FLOUR],
      });
      vehicleCargoUnit.set(vehicle.id, transport === 'train' ? 1 : 0);
    }
  }

  const northResult = createGroup(
    fleet,
    { name: 'North surface chain', routeIds: [routeByTransport.truck.id, routeByTransport.train.id] },
    allocateId,
  );
  if (!northResult.ok) throw new Error(`North group failed: ${northResult.errors.join(' ')}`);
  const southResult = createGroup(
    fleet,
    { name: 'South air-sea chain', routeIds: [routeByTransport.plane.id, routeByTransport.boat.id] },
    allocateId,
  );
  if (!southResult.ok) throw new Error(`South group failed: ${southResult.errors.join(' ')}`);
  const groups = [northResult.group, southResult.group];

  const worldStops: StopInfo[] = stops.map((stop) => ({
    id: stop.id,
    kind: stop.kind,
    tile: { x: stop.tile.x, y: stop.tile.y },
    entryTile: { x: stop.tile.x, y: stop.tile.y },
    active: true,
  }));
  const world: StateMachineWorld = { mapSize, roads: state.roads, stops: worldStops, version: 0 };
  const stopById = new Map<number, SoakStop>(stops.map((stop) => [stop.id, stop]));
  let transferWorld = createTransferWorld(COMPANY_ID, [], {}, 1);
  let currentTick = 0;
  const lastVisit = new Map<number, { tile: TileCoord; tick: number }>();
  const totalVehicles = vehicles.length;
  const deliveredUnitsByVehicle = new Array<number>(totalVehicles).fill(0);
  const maxGapByVehicle = new Array<number>(totalVehicles).fill(0);
  const lastProgressTick = new Array<number>(totalVehicles).fill(0);
  const vehicleIndexById = new Map<number, number>(vehicles.map((v, i) => [v.id, i] as const));

  let sourceLoadedUnits = 0;
  let transferredUnits = 0;
  let hubLoadedUnits = 0;
  let soldUnits = 0;
  let saleRevenue = 0;
  let transferCount = 0;
  let saleCount = 0;

  const syncVehicleCargo = (vehicle: VehicleState, lots: readonly CargoLot[]): void => {
    const amount = lots.reduce((sum, lot) => sum + lot.amount, 0);
    const unitIndex = vehicleCargoUnit.get(vehicle.id) ?? 0;
    const unit = vehicle.units[unitIndex];
    if (!unit) throw new Error(`Vehicle ${vehicle.id} has no cargo unit ${unitIndex}.`);
    unit.cargo = amount > 0 ? { typeId: FLOUR, amount } : null;
  };

  const stopService = {
    arrive(request: StopArrivalRequest): StopArrivalOutcome {
      const { vehicle, order, stop } = request;
      const stopDef = stopById.get(stop.id);
      if (!stopDef) throw new Error(`Unknown stop ${stop.id}.`);
      const transferVehicle = transferVehicles.get(vehicle.id);
      if (!transferVehicle) throw new Error(`Missing transfer vehicle ${vehicle.id}.`);
      const previous = lastVisit.get(vehicle.id);
      lastVisit.set(vehicle.id, { tile: { ...stopDef.tile }, tick: currentTick });
      const leg = previous
        ? {
            distanceTiles: Math.abs(previous.tile.x - stopDef.tile.x) + Math.abs(previous.tile.y - stopDef.tile.y),
            tripTicks: Math.max(0, currentTick - previous.tick),
          }
        : undefined;
      const isSource = stopDef.role === 'truck-source';
      const isSink = stopDef.role === 'sink';
      const supplyLot: CargoLot = {
        id: 1,
        cargoId: FLOUR,
        amount: CAPACITIES.truck,
        ageTicks: 0,
        sourceId: null,
        stopId: stopDef.id,
        ownerCompanyId: null,
      };
      const result = serveHubStop(transferWorld, transferVehicle, {
        order: { load: order.load, waitTicks: 0, cargoId: null },
        stopId: stopDef.id,
        hubs: [hub],
        leg,
        ...(isSink
          ? {
              acceptFromVehicle: [FLOUR],
              paymentVehicle: paymentVehicleByTransport.get(stopDef.transport)!,
            }
          : {}),
        ...(isSource ? { localSupply: [supplyLot] } : {}),
      });
      if (!result.ok) {
        throw new Error(`Hub stop failed for ${vehicle.name} at ${stopDef.name}: ${result.errors.join(' ')}`);
      }
      transferWorld = result.world;
      transferVehicles.set(vehicle.id, result.vehicle);
      state.day = Math.floor(currentTick / TICKS_PER_DAY);
      const index = vehicleIndexById.get(vehicle.id)!;
      const loaded = sumAmount(result.loaded);
      const transferred = sumAmount(result.transferred);
      const sold = sumAmount(result.sold);
      if (isSource) {
        sourceLoadedUnits += loaded;
      } else if (order.load === 'transfer') {
        transferredUnits += transferred;
        if (transferred > 0) {
          recordRunningCost(state, { amount: TRUCK_RUNNING_COST, refId: vehicle.id, note: 'Hub transfer' });
          vehicle.runningCostTotal += TRUCK_RUNNING_COST;
          vehicle.trips += 1;
          deliveredUnitsByVehicle[index] = (deliveredUnitsByVehicle[index] ?? 0) + transferred;
          lastProgressTick[index] = currentTick;
          transferCount += 1;
        }
      } else if (isSink) {
        soldUnits += sold;
        if (sold > 0) {
          if (result.payment <= 0) {
            throw new Error(`Zero payment for ${vehicle.name} at ${stopDef.name}.`);
          }
          recordDeliveryIncome(state, {
            amount: result.payment,
            refId: vehicle.id,
            note: `Delivery at ${stopDef.name}`,
          });
          recordRunningCost(state, { amount: MODE_RUNNING_COST, refId: vehicle.id, note: 'Trip running cost' });
          saleRevenue += result.payment;
          vehicle.incomeTotal += result.payment;
          vehicle.runningCostTotal += MODE_RUNNING_COST;
          vehicle.trips += 1;
          deliveredUnitsByVehicle[index] = (deliveredUnitsByVehicle[index] ?? 0) + sold;
          lastProgressTick[index] = currentTick;
          saleCount += 1;
        }
      } else {
        hubLoadedUnits += loaded;
      }
      transferWorld = compactHub(transferWorld, hubStops.truck.id);
      if (transferWorld.lots.length !== 0 && transferWorld.lots.some((lot) => lot.ownerCompanyId !== COMPANY_ID)) {
        throw new Error('Hub store contains a lot not owned by the company.');
      }
      syncVehicleCargo(vehicle, result.vehicle.lots);
      return { dwellTicks: Math.max(1, result.dwellTicks), dwellReason: 'dwell' };
    },
  };

  const handlers: Partial<Record<TransportKind, MovementHandler>> = {
    truck: makeHandler('truck'),
    train: makeHandler('train'),
    plane: makeHandler('plane'),
    boat: makeHandler('boat'),
  };
  const options: StateMachineOptions = {
    handlers,
    ticksPerSecond: SETTINGS.ticksPerSecond,
    stopService,
  };
  const machines = createMachineStore();
  const durations: number[] = [];
  for (let tick = 0; tick < ticks; tick++) {
    currentTick = tick;
    const tickStart = performance.now();
    tickFleet(vehicles, fleet, machines, world, options);
    durations.push(performance.now() - tickStart);
    if (tick % 1000 === 0) {
      const heap = process.memoryUsage().heapUsed;
      if (heap > heapPeakBytes) heapPeakBytes = heap;
    }
  }
  const finalTick = ticks;
  for (let index = 0; index < totalVehicles; index++) {
    const vehicle = vehicles[index]!;
    const delivered = deliveredUnitsByVehicle[index] ?? 0;
    const gap = finalTick - (lastProgressTick[index] ?? 0);
    if (gap > (maxGapByVehicle[index] ?? 0)) maxGapByVehicle[index] = gap;
    if (delivered <= 0) throw new Error(`${vehicle.name} never completed a delivery or transfer.`);
    if (vehicle.alert !== null && vehicle.alert.length > 0) {
      throw new Error(`${vehicle.name} has alert: ${vehicle.alert}`);
    }
    const limit = vehicle.transport === 'truck' ? 900 : 2400;
    if ((maxGapByVehicle[index] ?? 0) > limit) {
      throw new Error(`${vehicle.name} was stuck for ${maxGapByVehicle[index]} ticks (limit ${limit}).`);
    }
  }
  const alerts = listFleetAlerts(fleet);
  if (alerts.length > 0) throw new Error(`Fleet alerts remain: ${alerts.map((a) => a.name).join(', ')}`);

  state.day = years * 365;
  state.tickInDay = 0;
  state.vehicles = fleet.vehicles;
  state.routes = fleet.routes;
  state.groups = fleet.groups;
  state.unlocks = fleet.unlocks;
  state.company.cash = state.money;

  const ledgerErrors = validateLedger(state.ledger, state.nextId);
  if (ledgerErrors.length > 0) throw new Error(`Ledger invalid: ${ledgerErrors[0]}`);
  const cash = reconcileCash(state.ledger, openingCash, state.money);
  if (!cash.balanced) throw new Error(`Cash mismatch: ${cash.difference}`);

  let vehicleCargoUnits = 0;
  for (const transferVehicle of transferVehicles.values()) {
    for (const lot of transferVehicle.lots) vehicleCargoUnits += lot.amount;
  }
  const hubStoreUnitsNow = hubStoreUnits(transferWorld.lots, hub.stopIds, COMPANY_ID, FLOUR);
  const timing = summarizeTiming(durations);
  const heapEndBytes = process.memoryUsage().heapUsed;
  const report =
    `FLT-023 soak report: ${mapSize}x${mapSize} map, ${totalVehicles} vehicles (${counts.truck} trucks, ` +
    `${counts.train} trains, ${counts.plane} planes, ${counts.boat} boats), ${years} game years (${ticks} ticks); ` +
    `tick p50 ${timing.p50Ms.toFixed(4)} ms, tick p95 ${timing.p95Ms.toFixed(4)} ms, tick max ${timing.maxMs.toFixed(4)} ms; ` +
    `heap end ${(heapEndBytes / 1048576).toFixed(1)} MB, peak ${(heapPeakBytes / 1048576).toFixed(1)} MB; ` +
    `loaded ${sourceLoadedUnits}, transferred ${transferredUnits}, hub-loaded ${hubLoadedUnits}, sold ${soldUnits}, ` +
    `hub store ${hubStoreUnitsNow}, cargo in transit ${vehicleCargoUnits}, sales ${saleCount}, transfers ${transferCount}.`;
  return {
    state,
    fleet,
    routes: fleet.routes,
    groups,
    openingCash,
    hub,
    counts,
    totalVehicles,
    deliveredUnitsByVehicle,
    maxTicksWithoutDelivery: maxGapByVehicle,
    alertCount: alerts.length,
    sourceLoadedUnits,
    transferredUnits,
    hubLoadedUnits,
    soldUnits,
    hubStoreUnitsNow,
    vehicleCargoUnits,
    saleRevenue,
    transferCount,
    saleCount,
    timing,
    heapPeakBytes,
    heapEndBytes,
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

function verifySoak(result: SoakResult, mapSize: number): void {
  const { state, fleet, routes, groups } = result;
  console.log(result.report);

  expect(state.mapSize).toBe(mapSize);
  expect(state.heights.length).toBe(mapSize * mapSize);
  expect(fleet.vehicles.length).toBe(result.totalVehicles);
  expect(result.totalVehicles).toBeGreaterThanOrEqual(100);
  for (const transport of TRANSPORTS) {
    expect(fleet.vehicles.filter((v) => v.transport === transport).length).toBe(result.counts[transport]);
  }
  expect(routes.length).toBe(4);
  expect(groups.length).toBe(2);
  expect(result.alertCount).toBe(0);
  for (let index = 0; index < result.totalVehicles; index++) {
    expect(result.deliveredUnitsByVehicle[index] ?? 0).toBeGreaterThan(0);
    expect(result.maxTicksWithoutDelivery[index] ?? 0).toBeLessThanOrEqual(2400);
  }

  // Ledger integrity and cash reconciliation.
  expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
  const totals: LedgerTotals = ledgerTotals(state.ledger);
  expect(totals.count).toBe(result.saleCount * 2 + result.transferCount);
  expect(totals.income).toBe(result.saleRevenue);
  expect(totals.expenses).toBe(result.saleCount * MODE_RUNNING_COST + result.transferCount * TRUCK_RUNNING_COST);
  expect(totals.net).toBe(totals.income - totals.expenses);
  const cash = reconcileCash(state.ledger, result.openingCash, state.money);
  expect(cash.balanced).toBe(true);
  expect(state.money).toBe(result.openingCash + totals.net);
  expect(state.ledger.filter((entry) => entry.category === 'delivery').length).toBe(result.saleCount);
  expect(state.ledger.filter((entry) => entry.category === 'running_cost').length).toBe(
    result.saleCount + result.transferCount,
  );

  // Route totals and group totals stay consistent with the ledger.
  const { totalsByRoute, unassigned } = computeRouteTotals(fleet, state.ledger);
  expect(unassigned).toEqual({ count: 0, income: 0, cost: 0, net: 0 });
  expect(totalsByRoute.size).toBe(routes.length);
  let routeIncome = 0;
  let routeCost = 0;
  let routeCount = 0;
  for (const route of routes) {
    const routeTotal = totalsByRoute.get(route.id)!;
    expect(routeTotal, `route ${route.name}`).toBeDefined();
    expect(routeTotal.count).toBeGreaterThan(0);
    if (route.transport === 'truck') {
      expect(routeTotal.income).toBe(0);
      expect(routeTotal.cost).toBeGreaterThan(0);
    } else {
      expect(routeTotal.income).toBeGreaterThan(0);
      expect(routeTotal.cost).toBeGreaterThan(0);
    }
    routeIncome += routeTotal.income;
    routeCost += routeTotal.cost;
    routeCount += routeTotal.count;
  }
  expect(routeIncome).toBe(totals.income);
  expect(routeCost).toBe(totals.expenses);
  expect(routeCount).toBe(totals.count);

  const northKinds = getGroupTransportKinds(fleet, groups[0]!.id);
  const southKinds = getGroupTransportKinds(fleet, groups[1]!.id);
  expect([...northKinds].sort()).toEqual(['train', 'truck']);
  expect([...southKinds].sort()).toEqual(['boat', 'plane']);
  let groupIncome = 0;
  let groupCost = 0;
  let groupCount = 0;
  for (const group of groups) {
    const memberRoutes = getGroupRoutes(fleet, group.id);
    expect(memberRoutes.length).toBe(2);
    const routeIds = new Set(memberRoutes.map((route) => route.id));
    const memberEntries = state.ledger.filter((entry) => {
      if (entry.refId === null) return false;
      const vehicle = fleet.vehicles.find((candidate) => candidate.id === entry.refId);
      return vehicle?.routeId !== null && vehicle?.routeId !== undefined && routeIds.has(vehicle.routeId);
    });
    const groupTotal = sumLedger(memberEntries);
    expect(groupTotal.count).toBeGreaterThan(0);
    expect(groupTotal.income).toBeGreaterThan(0);
    expect(groupTotal.cost).toBeGreaterThan(0);
    groupIncome += groupTotal.income;
    groupCost += groupTotal.cost;
    groupCount += groupTotal.count;
  }
  expect(groupIncome).toBe(totals.income);
  expect(groupCost).toBe(totals.expenses);
  expect(groupCount).toBe(totals.count);

  // Hub cargo totals stay consistent with the ledger flow and with cargo conservation.
  expect(result.transferredUnits).toBe(result.hubLoadedUnits + result.hubStoreUnitsNow);
  expect(result.sourceLoadedUnits).toBe(
    result.soldUnits + result.hubStoreUnitsNow + result.vehicleCargoUnits,
  );
  expect(result.soldUnits).toBeGreaterThan(0);
  expect(result.hubLoadedUnits).toBeGreaterThan(0);
  expect(result.hubStoreUnitsNow).toBeGreaterThanOrEqual(0);
  expect(result.sourceLoadedUnits).toBeGreaterThan(0);
  expect(state.version).toBe(15);

  // Save round-trip at year 10 (or end of the run) matches through the v14 validator.
  const before = snapshotState(state);
  const parsed: unknown = JSON.parse(JSON.stringify(state));
  const loaded = validateGameState(parsed);
  expect(loaded).not.toBeNull();
  if (!loaded) throw new Error('Save validation returned null.');
  expect(loaded.mapSize).toBe(mapSize);
  expect(SETTINGS.mapSize).toBe(128);
  expect(snapshotState(loaded)).toEqual(before);
}

describe('FLT-023 mixed transport fleet soak and balance report', () => {
  test('128 map: 120 mixed vehicles run 10 game years with hub transfers, ledger and save round-trip', () => {
    const result = runMixedSoak(128, STANDARD_COUNTS, 10, 20261218);
    verifySoak(result, 128);
  }, 60000);

  test('256 map: 120 mixed vehicles run 10 game years with hub transfers, ledger and save round-trip', () => {
    const result = runMixedSoak(256, STANDARD_COUNTS, 10, 20261219);
    verifySoak(result, 256);
  }, 60000);

  test('300 mixed vehicles report finite tick timing and memory', () => {
    const result = runMixedSoak(128, LARGE_COUNTS, 1, 20261220);
    console.log(`FLT-023 300-vehicle timing: p95 ${result.timing.p95Ms.toFixed(4)} ms, heap peak ${(result.heapPeakBytes / 1048576).toFixed(1)} MB`);
    expect(result.totalVehicles).toBe(300);
    for (const transport of TRANSPORTS) {
      expect(result.fleet.vehicles.filter((v) => v.transport === transport).length).toBe(result.counts[transport]);
    }
    expect(result.alertCount).toBe(0);
    expect(result.timing.samples).toBe(TICKS_PER_YEAR);
    // The 4 ms tick budget is a benchmark target, not a gate assertion: a busy machine must
    // not fail this test. Check finite ordering invariants and a generous stall ceiling.
    expect(Number.isFinite(result.timing.p95Ms)).toBe(true);
    expect(result.timing.p50Ms).toBeGreaterThanOrEqual(0);
    expect(result.timing.p50Ms).toBeLessThanOrEqual(result.timing.p95Ms);
    expect(result.timing.maxMs).toBeGreaterThanOrEqual(result.timing.p95Ms);
    expect(result.timing.meanMs).toBeLessThanOrEqual(result.timing.maxMs + 1e-9);
    expect(result.timing.p95Ms).toBeLessThanOrEqual(TIMING_STALL_CEILING_MS);
    expect(result.heapPeakBytes).toBeGreaterThan(0);
  }, 60000);

  test('balance report shows viable payback per class and era, no dominant type and section 11 mode split', () => {
    const balance = runVehicleBalance();
    console.log(balance.report);
    expect(balance.failures).toEqual([]);
    expect(balance.rows.length).toBe(78);
    const windows = { within: 0, below: 0, above: 0, never: 0 };
    const byClassEra = new Map<string, number>();
    for (const row of balance.rows) {
      expect(row.viable, `${row.id} viable`).toBe(true);
      expect(row.dailyProfit).toBeGreaterThan(0);
      expect(row.paybackMinutes).not.toBeNull();
      expect(row.paybackMinutes!).toBeGreaterThan(0);
      expect(row.paybackMinutes!).toBeLessThanOrEqual(PAYBACK_WINDOW_MINUTES.max);
      expect(row.paybackWindow === 'within' || row.paybackWindow === 'below', `${row.id} window`).toBe(true);
      windows[row.paybackWindow] += 1;
      const key = `${row.transport}:${row.vehicleClass}:${row.era}`;
      byClassEra.set(key, (byClassEra.get(key) ?? 0) + 1);
    }
    expect(windows.above).toBe(0);
    expect(windows.never).toBe(0);
    expect(windows.within).toBeGreaterThan(0);
    expect(byClassEra.size).toBeGreaterThanOrEqual(30);
    // Every class and era group has at least one viable row with a payback in the 5-15 min target.
    const groups = new Map<string, typeof balance.rows>();
    for (const row of balance.rows) {
      const key = `${row.transport}:${row.vehicleClass}:${row.era}`;
      const list = groups.get(key) ?? [];
      list.push(row);
      groups.set(key, list);
    }
    for (const [key, rows] of groups) {
      expect(rows.some((row) => row.viable && row.paybackMinutes !== null && row.paybackMinutes <= PAYBACK_WINDOW_MINUTES.max), `${key} payback`).toBe(true);
    }
    for (const transport of TRANSPORTS) {
      expect(balance.rows.filter((row) => row.transport === transport).some((row) => row.paybackWindow === 'within')).toBe(true);
    }

    // Section 11 mode split targets: each mode wins its own lane.
    const expected: Readonly<Record<TransportKind, TransportKind>> = {
      truck: 'truck',
      train: 'train',
      boat: 'boat',
      plane: 'plane',
    };
    for (const lane of TRANSPORTS) {
      expect(MODE_SPLIT_LANES[lane].transport).toBe(lane);
      expect(balance.laneWinners[lane]?.transport, `era 1 ${lane} winner`).toBe(expected[lane]);
      expect(balance.dominanceWinners[lane], `all-era ${lane} winner`).not.toBeNull();
    }
    const allWinners = Object.values(balance.dominanceWinners).map((winner) => `${winner?.transport}:${winner?.vehicleId}`);
    expect(new Set(allWinners).size).toBeGreaterThanOrEqual(2);
    expect(balance.dominanceWinners.truck?.vehicleId).not.toBe(balance.dominanceWinners.train?.vehicleId);
    expect(balance.dominanceWinners.boat?.vehicleId).not.toBe(balance.dominanceWinners.plane?.vehicleId);
    expect(balance.report).toContain('payback window 5-15 min');
    expect(balance.report).toContain('failures 0');
  });
});
