import { getIndustryType } from '../../data/industries';
import { AIRPORT_KIND_DEFS, listAirports } from '../air/airports';
import type { Orientation } from '../../data/orientation';
import { getOrientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import { SIM_CARGO_TYPES, getSimCargo } from '../cargo/types';
import { recordDeliveryIncome } from '../economy/ledger';
import { cycleCargoPayment } from '../economy/cycles';
import { recordLiveContractDelivery } from '../economy/contracts';
import {
  recordRuntimeDelivery,
  runtimeAcceptsCargo,
  runtimeRoom,
  stationRecipeSupply,
  takeProductionOutput,
} from '../cargo/runtime';
import { recordLiveStationVisit } from '../cargo/rating';
import { deriveHubs, hubForStop, hubStoreTotals, type RouteHub } from '../routes/hubs';
import { DOCK_KIND_DEFS, listDocks } from '../water/docks';
import { listRailDepots } from '../rail/depots';
import type { Route, RouteOrder } from '../routes/types';
import type { GameState, StationState, TileCoord } from '../types';
import type { AlertStopInfo } from './alerts';
import type { SimContext } from '../core/state';
import { advanceRefits } from './refit';
import { runAutoReplace, runMaintainCount, type AutoReplaceOptions } from './autoReplace';
import {
  applyServiceReset,
  applyVehicleWear,
  findNearestServiceDepot,
  getVehicleReliability,
  isPastServiceThreshold,
  runReliabilityCheck,
} from './service';
import {
  DEFAULT_MOVEMENT_HANDLERS,
  beginTruckRoadTick,
  createMachineStore,
  createTruckMovementHandler,
  setVehicleOrderIndex,
  tickFleet,
  tickVehicleOnTemporaryOrders,
  type MachineStore,
  type StateMachineOptions,
  type StateMachineWorld,
  type StopArrivalOutcome,
  type StopArrivalRequest,
  type StopDwellOutcome,
  type StopDwellRequest,
  type StopInfo,
  type StopService,
  type TruckMovementHandler,
  type TruckRoadRuntime,
} from './stateMachine';
import { getUnitCargoIds, unitCanCarryCargo } from './classRules';
import {
  ageHubStoreCargo,
  createTransferWorld,
  serveHubStop,
  type TransferCargoHold,
  type TransferVehicle,
  type TransferWorld,
} from './transfer';
import {
  LIVE_VEHICLE_REGISTRY,
  fleetVehicleRunningCostPerDay,
  liveVehicleType,
  unitTypeCapacity,
  vehiclePaymentVehicle,
  type LiveRailRuntime,
} from './liveMovement';
import { RailBlockController, RailPathCache } from '../rail/path';
import { RailReservationQueue } from '../rail/reservations';
import {
  abandonBay,
  beginService,
  getQueueEntry,
  readStopQueue,
  releaseBay,
  requestBay,
  syncStopQueues,
} from '../roads/queues';
import { TOWN_STOP_RULES, townStopRecords } from '../roads/townStops';
import { townDemandPayment } from '../towns/demand';
import { recordTownService } from '../towns/rating';
import { deliverToTownStop, liveTownStopInfo } from '../towns/stops';
import { STOP_KIND_FOR_TRANSPORT } from './drafts';
import { MilestoneUnlockHooks, applyLiveDeliveryMilestones } from './milestoneHooks';
import type { CargoLot, Depot, Stop, VehicleState } from './types';

// FLT-025 live fleet tick. Every non-mirror fleet vehicle runs the FLT-003 order state machine
// with real movement handlers (truck, train, boat, plane), stop service through serveHubStop,
// hub store aging, refits, daily running costs, wear and the daily reliability check. Hub and
// machine state are runtime-only on SimContext and start empty on load; nothing is added to
// GameState or the save shape.

interface VisitRecord {
  tick: number;
  tile: TileCoord;
}

export interface LiveFleetRuntime extends LiveRailRuntime {
  machines: MachineStore;
  transferWorld: TransferWorld;
  transferVehicles: Map<number, TransferVehicle>;
  lastVisit: Map<number, VisitRecord>;
  dayDistance: Map<number, number>;
  // Real tiles driven since the vehicle's last stop visit, the tile it started the current tick
  // on, and the vehicles already served at a stop this tick (FLT-029). Runtime only.
  legDriven: Map<number, number>;
  tickStartTile: Map<number, TileCoord>;
  arrivedThisTick: Set<number>;
  // Session milestone hooks (VEH-009) shared by the whole live game. Runtime only, never saved.
  milestones: MilestoneUnlockHooks;
  // Rail block id space the block controller was last reset for (FLT-036).
  railBlocksVersion: number | null;
  // RD-035: the live tick runtime owns the rail tile reservation queue and graph version.
  railReservations: RailReservationQueue;
  railReservationVersion: number | null;
  // Stop queue status per vehicle, refreshed once per tick (FLT-037).
  stopQueueCache: Map<number, { stopId: number; status: 'waiting' | 'reserved' | 'servicing' }>;
  queueNormalized: boolean;
  // Per-simulation road runtime for the live truck handler (RD-038): graded road graph and
  // path cache, one-way rules and the per-tick flow/congestion views.
  truckRoad: TruckRoadRuntime;
  truckMovement: TruckMovementHandler;
  // FLT-054: live service intervals. A due vehicle either heads to a depot on a temporary
  // depot order or keeps a no-depot service alert while it runs its normal route. Runtime only.
  serviceTrips: Map<number, ServiceTrip>;
  // Next temporary service depot order ID. Negative so it never collides with saved order IDs.
  nextServiceOrderId: number;
}

// FLT-054 service interval trip state for one live vehicle.
export interface ServiceHeadingTrip {
  kind: 'heading';
  depot: Depot;
  entryTile: TileCoord;
  // Temporary depot order the state machine follows until the vehicle parks at the depot.
  order: RouteOrder;
  // Route order index the vehicle resumes when service finishes.
  resumeOrder: number;
}

export interface ServiceNoDepotTrip {
  kind: 'noDepot';
  message: string;
}

export type ServiceTrip = ServiceHeadingTrip | ServiceNoDepotTrip;

function companyIdOf(state: GameState): number {
  const id = state.company?.id;
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 ? id : 1;
}

export function createLiveFleetRuntime(state: GameState): LiveFleetRuntime {
  const truckMovement = createTruckMovementHandler();
  return {
    truckRoad: truckMovement.roadRuntime,
    truckMovement,
    machines: createMachineStore(),
    transferWorld: createTransferWorld(companyIdOf(state), [], {}, 1),
    transferVehicles: new Map(),
    lastVisit: new Map(),
    dayDistance: new Map(),
    legDriven: new Map(),
    tickStartTile: new Map(),
    arrivedThisTick: new Set(),
    milestones: new MilestoneUnlockHooks(),
    railBlocks: new RailBlockController(),
    railPaths: new RailPathCache(),
    railReservations: new RailReservationQueue(),
    railReservationVersion: null,
    railHeld: new Map(),
    railTrains: new Set(),
    railGridVersion: null,
    railGrid: null,
    railBlocksVersion: null,
    stopQueueCache: new Map(),
    queueNormalized: false,
    serviceTrips: new Map(),
    nextServiceOrderId: -1,
  };
}

function stateRailVersion(state: GameState): number {
  const raw = state.rail;
  if (!raw || typeof raw !== 'object') return 0;
  const version = raw.graphVersion;
  return typeof version === 'number' && Number.isInteger(version) && version >= 0 ? version : 0;
}

// A rail edit renumbers blocks and bumps the rail graph version. Drop the old holders and
// stale path cache entries so trains claim blocks under the new id space.
function syncRailRuntime(runtime: LiveFleetRuntime, state: GameState): void {
  const version = stateRailVersion(state);
  if (runtime.railBlocksVersion === version) return;
  runtime.railBlocksVersion = version;
  runtime.railBlocks.clear();
  runtime.railHeld.clear();
  runtime.railTrains.clear();
  if (runtime.railReservationVersion !== version) {
    runtime.railReservations.clear();
    runtime.railReservationVersion = version;
  }
  runtime.railGrid = null;
  runtime.railGridVersion = null;
  runtime.railPaths.syncVersion(version);
}

// Release blocks and tile reservations held or queued by trains that are not driving a live
// leg (sold, paused, dwelling, loading, waiting or removed). Keeps a stale claim from blocking
// the line and promotes waiting trains in FIFO order when tiles free up.
function reconcileRailBlocks(runtime: LiveFleetRuntime, vehicles: readonly VehicleState[]): void {
  const active = new Set<number>();
  for (const vehicle of vehicles) {
    if (vehicle.transport !== 'train') continue;
    if (
      vehicle.status === 'driving' &&
      Array.isArray(vehicle.path) &&
      vehicle.path.length >= 2 &&
      vehicle.pathIndex >= 0 &&
      vehicle.pathIndex < vehicle.path.length - 1
    ) {
      active.add(vehicle.id);
    }
  }
  const queue = runtime.railReservations;
  const known = new Set<number>();
  for (const id of runtime.railTrains) known.add(id);
  for (const id of runtime.railHeld.keys()) known.add(id);
  for (const reservation of queue.table.reservations()) known.add(reservation.trainId);
  for (const waitingId of queue.waiting()) known.add(waitingId);
  for (const id of known) {
    if (active.has(id)) continue;
    queue.release(id);
    runtime.railBlocks.abandon(id);
    runtime.railHeld.delete(id);
    runtime.railTrains.delete(id);
  }
}

// Apply the shared milestone hooks after a live delivery booked by the legacy truck or a fleet
// vehicle. The hooks merge the company counters (ledger deliveries, routes, vehicles, company
// value and fleet units) into the unlock state and unlock any vehicle type whose milestone was
// reached. The session hooks on the live runtime are reused so a type is announced once.
export function syncLiveDeliveryMilestones(ctx: SimContext): void {
  const runtime = ctx.fleet ?? (ctx.fleet = createLiveFleetRuntime(ctx.state));
  if (!Array.isArray(ctx.state.ledger)) return;
  applyLiveDeliveryMilestones(ctx.state, runtime.milestones);
}

function copyTile(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function stationEntryPoint(st: StationState): TileCoord {
  const o = getOrientation(st.orientation);
  return { x: st.tile.x + o.dx, y: st.tile.y + o.dy };
}

export interface LiveStops {
  infos: StopInfo[];
  definitions: Stop[];
}

// Stops the live fleet can serve: legacy truck stops, rail stations, passenger/cargo docks and
// airports. Boatyards (dock role 'depot') and hangars (airport role 'hangar') are vehicle depots,
// not stops, so they never join a stop list or a hub.
export function collectLiveStops(state: GameState): LiveStops {
  const infos: StopInfo[] = [];
  const definitions: Stop[] = [];

  for (const st of state.stations) {
    const entry = stationEntryPoint(st);
    infos.push({
      id: st.id,
      kind: 'truck_stop',
      tile: copyTile(st.tile),
      entryTile: entry,
      // The truck handler plans a real road path and reports a waiting alert when the stop
      // has no road connection. Other modes may use the same stop tile with their network.
      active: true,
    });
    definitions.push({
      id: st.id,
      kind: 'truck_stop',
      name: `Truck stop ${st.id}`,
      tile: copyTile(st.tile),
      orientation: st.orientation,
      tiles: [copyTile(st.tile)],
      bays: 1,
      industryId: st.industryId,
    });
  }

  // TWN-014: town-linked stops live in RD-008 stopBays. Only linked town stops join the live
  // stop list; plain RD-008 stops keep their existing non-town behavior.
  if (Array.isArray(state.towns) && state.townStops) {
    for (const record of townStopRecords(state)) {
      const stopRecord = record.stop;
      infos.push({
        id: stopRecord.id,
        kind: 'truck_stop',
        tile: copyTile(stopRecord.tile),
        entryTile: copyTile(stopRecord.entry),
        active: true,
      });
      definitions.push({
        id: stopRecord.id,
        kind: 'truck_stop',
        name: stopRecord.name.trim().length > 0 ? stopRecord.name : `Town stop ${stopRecord.id}`,
        tile: copyTile(stopRecord.tile),
        orientation: stopRecord.orientation,
        tiles: stopRecord.tiles.map(copyTile),
        bays: stopRecord.bays,
        industryId: stopRecord.industryId,
      });
    }
  }

  for (const record of state.railStations?.stations ?? []) {
    infos.push({
      id: record.id,
      kind: 'rail_station',
      tile: copyTile(record.tile),
      entryTile: copyTile(record.entry),
      active: true,
    });
    definitions.push({
      id: record.id,
      kind: 'rail_station',
      name: record.name,
      tile: copyTile(record.tile),
      orientation: record.orientation as Orientation,
      tiles: record.tiles.map(copyTile),
      bays: record.bays,
      industryId: null,
    });
  }

  for (const dock of state.docks?.docks ?? []) {
    const dockDef = DOCK_KIND_DEFS[dock.kind];
    if (!dockDef || dockDef.role !== 'stop') continue;
    infos.push({
      id: dock.id,
      kind: 'dock',
      tile: copyTile(dock.tile),
      entryTile: copyTile(dock.entry),
      active: true,
    });
    definitions.push({
      id: dock.id,
      kind: 'dock',
      name: dock.name,
      tile: copyTile(dock.tile),
      orientation: 0,
      tiles: dock.tiles.map(copyTile),
      bays: dock.bays,
      industryId: null,
    });
  }

  for (const airport of state.airports?.airports ?? []) {
    const airportDef = AIRPORT_KIND_DEFS[airport.kind];
    if (!airportDef || airportDef.role !== 'airport') continue;
    infos.push({
      id: airport.id,
      kind: 'airport',
      tile: copyTile(airport.tile),
      entryTile: copyTile(airport.tile),
      active: true,
    });
    definitions.push({
      id: airport.id,
      kind: 'airport',
      name: airport.name,
      tile: copyTile(airport.tile),
      orientation: 0,
      tiles: airport.tiles.map(copyTile),
      bays: airport.bays,
      industryId: null,
    });
  }

  return { infos, definitions };
}

// Depot targets the live fleet can drive to for a Go To depot order. Road depots use the road
// tile in front of the depot, rail depots an adjacent track tile, boatyards their water berth
// and hangars the tile in front of the hangar. Depot stops are kept out of collectLiveStops so
// they never join a hub or a stop capacity list.
export function collectLiveDepotStops(state: GameState): StopInfo[] {
  const stops: StopInfo[] = [];
  for (const depot of state.depots ?? []) {
    const orientation = getOrientation(depot.orientation);
    stops.push({
      id: depot.id,
      tile: copyTile(depot.tile),
      entryTile: { x: depot.tile.x + orientation.dx, y: depot.tile.y + orientation.dy },
      active: true,
    });
  }
  for (const record of state.railDepots?.depots ?? []) {
    const entry = record.trackTiles?.[0] ?? record.tile;
    stops.push({
      id: record.id,
      tile: copyTile(record.tile),
      entryTile: copyTile(entry),
      active: true,
    });
  }
  for (const dock of state.docks?.docks ?? []) {
    const dockDef = DOCK_KIND_DEFS[dock.kind];
    if (!dockDef || dockDef.role !== 'depot') continue;
    const entry = dock.entry ?? dock.tile;
    stops.push({
      id: dock.id,
      tile: copyTile(dock.tile),
      entryTile: copyTile(entry),
      active: true,
    });
  }
  for (const airport of state.airports?.airports ?? []) {
    const airportDef = AIRPORT_KIND_DEFS[airport.kind];
    if (!airportDef || airportDef.role !== 'hangar') continue;
    stops.push({
      id: airport.id,
      tile: copyTile(airport.tile),
      entryTile: { x: airport.tile.x, y: airport.tile.y - 1 },
      active: true,
    });
  }
  return stops;
}

// Live stop data for the alert center: the live stop list plus the mode fields and cargo
// counts the fleet alert rules read. Truck stops carry waiting cargo and the stop cap, docks
// carry berth depth, airports carry their size class and hub lots become cargoWaiting by stop.
export function collectLiveAlertStops(
  state: GameState,
  lots: readonly CargoLot[] = [],
): AlertStopInfo[] {
  const stops = collectLiveStops(state);
  const definitions = new Map(stops.definitions.map((stop) => [stop.id, stop]));
  const waitingByStop = new Map<number, Record<string, number>>();
  for (const lot of lots) {
    if (lot.stopId === null || !(lot.amount > 0)) continue;
    const waiting = waitingByStop.get(lot.stopId) ?? {};
    waiting[lot.cargoId] = (waiting[lot.cargoId] ?? 0) + lot.amount;
    waitingByStop.set(lot.stopId, waiting);
  }
  const stations = new Map(state.stations.map((station) => [station.id, station]));
  const railById = new Map((state.railStations?.stations ?? []).map((record) => [record.id, record]));
  const dockById = new Map((state.docks?.docks ?? []).map((dock) => [dock.id, dock]));
  const airportById = new Map((state.airports?.airports ?? []).map((airport) => [airport.id, airport]));
  interface AlertStopExtras {
    name?: string;
    airportClass?: AlertStopInfo['airportClass'];
    depth?: number;
    cargoWaiting?: Readonly<Record<string, number>>;
    storageCapacity?: number;
    storedUnits?: number;
  }
  const out: AlertStopInfo[] = [];
  for (const info of stops.infos) {
    const extra: AlertStopExtras = {};
    const definition = definitions.get(info.id) ?? null;
    if (definition && definition.name.trim().length > 0) extra.name = definition.name;
    const waiting: Record<string, number> = { ...(waitingByStop.get(info.id) ?? {}) };
    if (info.kind === 'truck_stop') {
      const station = stations.get(info.id);
      if (station) {
        const amount = Math.floor(station.waiting + 1e-9);
        if (amount > 0) {
          const industry =
            station.industryId === null
              ? null
              : (state.industries.find((entry) => entry.id === station.industryId) ?? null);
          const cargoId = industry ? (getIndustryType(industry.typeId)?.outputCargoId ?? null) : null;
          if (cargoId !== null) waiting[cargoId] = (waiting[cargoId] ?? 0) + amount;
        }
        extra.storageCapacity = SETTINGS.stopCargoCap;
        extra.storedUnits = station.waiting;
      }
    } else if (info.kind === 'rail_station') {
      const record = railById.get(info.id);
      if (record && extra.name === undefined && record.name.trim().length > 0) extra.name = record.name;
    } else if (info.kind === 'dock') {
      const dock = dockById.get(info.id);
      if (dock) {
        extra.depth = dock.berthDepth;
        if (extra.name === undefined && dock.name.trim().length > 0) extra.name = dock.name;
      }
    } else if (info.kind === 'airport') {
      const airport = airportById.get(info.id);
      if (airport) {
        if (airport.kind !== 'hangar') extra.airportClass = airport.kind;
        if (extra.name === undefined && airport.name.trim().length > 0) extra.name = airport.name;
      }
    }
    if (Object.keys(waiting).length > 0) extra.cargoWaiting = waiting;
    out.push({ ...info, ...extra });
  }
  return out;
}

function currentTick(state: GameState): number {
  return state.day * SETTINGS.ticksPerDay + state.tickInDay;
}

function aggregateLots(lots: readonly CargoLot[]): { cargoId: string; amount: number }[] {
  const totals = new Map<string, number>();
  for (const lot of lots) {
    if (lot.amount <= 0) continue;
    totals.set(lot.cargoId, (totals.get(lot.cargoId) ?? 0) + lot.amount);
  }
  return [...totals.entries()].map(([cargoId, amount]) => ({ cargoId, amount }));
}

function cargoHasTownDemand(cargoId: string): boolean {
  try {
    return getSimCargo(cargoId).townDemand !== null;
  } catch {
    return false;
  }
}

interface VehicleTransferCapabilities {
  capacity: number;
  accepts: string[];
  holds: TransferCargoHold[];
}

// Cargo a vehicle can carry: one hold per cargo-carrying unit, with that unit's own capacity
// and the cargo ids its type cargo classes allow. Zero-capacity units add no hold.
function transferCapabilities(vehicle: VehicleState): VehicleTransferCapabilities {
  const holds: TransferCargoHold[] = [];
  let capacity = 0;
  for (const unit of vehicle.units) {
    const type = liveVehicleType(unit.typeId);
    const unitCapacity = unitTypeCapacity(unit.typeId);
    if (!type || unitCapacity <= 0) continue;
    holds.push({ capacity: unitCapacity, accepts: getUnitCargoIds(type) });
    capacity += unitCapacity;
  }
  const accepts = SIM_CARGO_TYPES.filter((cargo) =>
    holds.some((hold) => hold.accepts?.includes(cargo.id) ?? false),
  ).map((cargo) => cargo.id);
  return { capacity, accepts, holds };
}

// Ensure the runtime transfer vehicle for this fleet vehicle exists. Cargo already on the
// units (for example from a loaded save) is seeded as in-transit lots. Capacities and cargo
// classes follow the current units, so a refit takes effect right away.
function ensureTransferVehicle(ctx: SimContext, vehicle: VehicleState): TransferVehicle {
  const runtime = ctx.fleet ?? (ctx.fleet = createLiveFleetRuntime(ctx.state));
  const capabilities = transferCapabilities(vehicle);
  const existing = runtime.transferVehicles.get(vehicle.id);
  if (existing) {
    existing.capacity = capabilities.capacity;
    existing.accepts = capabilities.accepts;
    existing.holds = capabilities.holds;
    return existing;
  }
  const lots: CargoLot[] = [];
  const world = runtime.transferWorld;
  for (const unit of vehicle.units) {
    const cargo = unit.cargo;
    if (!cargo || !(cargo.amount > 0)) continue;
    const amount = Math.floor(cargo.amount);
    if (amount <= 0) continue;
    const same = lots.find((lot) => lot.cargoId === cargo.typeId);
    if (same) {
      same.amount += amount;
      continue;
    }
    const id = world.nextLotId++;
    lots.push({
      id,
      cargoId: cargo.typeId,
      amount,
      ageTicks: 0,
      sourceId: null,
      stopId: null,
      ownerCompanyId: world.companyId,
    });
    if (!world.trips[id]) world.trips[id] = { legs: [], storageTicks: 0 };
  }
  const tv: TransferVehicle = {
    lots,
    capacity: capabilities.capacity,
    accepts: capabilities.accepts,
    holds: capabilities.holds,
  };
  runtime.transferVehicles.set(vehicle.id, tv);
  return tv;
}

// Copy the transfer vehicle cargo back onto the vehicle units. Each cargo-carrying unit takes
// one cargo type up to its own capacity and only cargo its type cargo classes allow.
function syncVehicleCargo(vehicle: VehicleState, lots: readonly CargoLot[]): void {
  for (const unit of vehicle.units) unit.cargo = null;
  const entries = aggregateLots(lots);
  if (entries.length === 0) return;
  const carriers = vehicle.units.filter((unit) => unitTypeCapacity(unit.typeId) > 0);
  if (carriers.length === 0) return;
  const loads: Array<{ typeId: string; amount: number } | null> = carriers.map(() => null);
  for (const entry of entries) {
    let left = entry.amount;
    for (let i = 0; i < carriers.length && left > 0; i++) {
      const type = liveVehicleType(carriers[i].typeId);
      if (!type || !unitCanCarryCargo(type, entry.cargoId)) continue;
      const current = loads[i];
      if (current && current.typeId !== entry.cargoId) continue;
      const room = unitTypeCapacity(carriers[i].typeId) - (current?.amount ?? 0);
      if (room <= 0) continue;
      const take = Math.min(left, room);
      if (current) current.amount += take;
      else loads[i] = { typeId: entry.cargoId, amount: take };
      left -= take;
    }
  }
  for (let i = 0; i < carriers.length; i++) {
    const load = loads[i];
    if (load) carriers[i].cargo = { typeId: load.typeId, amount: load.amount };
  }
}

function bookDelivery(state: GameState, vehicle: VehicleState, payment: number, stop: StopInfo): void {
  if (!(payment > 0)) return;
  try {
    recordDeliveryIncome(state, {
      amount: payment,
      refId: vehicle.id,
      note: `Delivery at stop ${stop.id}`,
    });
  } catch {
    // Keep the payment even when the ledger cannot take the entry.
    state.money += payment;
  }
  vehicle.incomeTotal += payment;
  vehicle.trips += 1;
}

interface LocalSupplyEntry {
  lot: CargoLot;
}

interface LocalSupply {
  station: StationState | null;
  typeId: string | null;
  producer: boolean;
  entries: LocalSupplyEntry[];
}

function publicLocalUnits(lots: readonly CargoLot[], stopId: number, cargoId: string): number {
  let sum = 0;
  for (const lot of lots) {
    if (lot.ownerCompanyId === null && lot.stopId === stopId && lot.cargoId === cargoId) {
      sum += lot.amount;
    }
  }
  return sum;
}

// Live stop supply: all whole recipe outputs and by-products on hand at the linked industry.
function localSupplyAt(state: GameState, stopId: number): { station: StationState | null; supply: LocalSupply } {
  const station = state.stations.find((st) => st.id === stopId) ?? null;
  const supply: LocalSupply = { station, typeId: null, producer: false, entries: [] };
  if (!station || station.industryId === null) return { station, supply };
  const industry = state.industries.find((ind) => ind.id === station.industryId);
  if (!industry) return { station, supply };
  const type = getIndustryType(industry.typeId);
  supply.typeId = industry.typeId;
  supply.producer = type.kind === 'producer';
  let lotId = 1;
  for (const entry of stationRecipeSupply(state, station.id)) {
    supply.entries.push({
      lot: {
        id: lotId++,
        cargoId: entry.cargoId,
        amount: entry.amount,
        ageTicks: 0,
        sourceId: industry.id,
        stopId: station.id,
        ownerCompanyId: null,
      },
    });
  }
  return { station, supply };
}

type LiveStopOutcome = StopArrivalOutcome & StopDwellOutcome;

function serveLiveStopCore(
  ctx: SimContext,
  definitions: readonly Stop[],
  vehicle: VehicleState,
  order: StopArrivalRequest['order'],
  stop: StopInfo,
  isDwell: boolean,
): LiveStopOutcome {
  const state = ctx.state;
  const runtime = ctx.fleet ?? (ctx.fleet = createLiveFleetRuntime(state));
  const tv = ensureTransferVehicle(ctx, vehicle);
  const { station, supply } = localSupplyAt(state, stop.id);
  const stopDefinition = definitions.find((entry) => entry.id === stop.id) ?? null;

  let hubs: RouteHub[];
  try {
    hubs = deriveHubs(definitions, runtime.transferWorld.lots);
  } catch {
    hubs = [];
  }

  let leg: { distanceTiles: number; tripTicks: number } | undefined;
  let visitTick = 0;
  let arrivalReliability: number | null = null;
  if (!isDwell) {
    visitTick = currentTick(state);
    // FLT-029: a leg is the real path the vehicle drove since its last stop visit, counted tile
    // by tile. A same-stop order arrives after zero driven tiles, so it adds no travel leg.
    const startTile = runtime.tickStartTile.get(vehicle.id);
    const tickMove = startTile
      ? Math.abs(vehicle.tile.x - startTile.x) + Math.abs(vehicle.tile.y - startTile.y)
      : 0;
    const driven = (runtime.legDriven.get(vehicle.id) ?? 0) + tickMove;
    if (driven > 0) {
      const previous = runtime.lastVisit.get(vehicle.id);
      leg = {
        distanceTiles: driven,
        tripTicks: previous
          ? Math.max(0, visitTick - previous.tick)
          : Math.max(0, vehicle.tripTicks),
      };
    }
    runtime.legDriven.set(vehicle.id, 0);
    runtime.arrivedThisTick.add(vehicle.id);
    // CRG-025: record the live vehicle visit at the stop with its effective reliability.
    try {
      const reliability = getVehicleReliability(vehicle, LIVE_VEHICLE_REGISTRY);
      arrivalReliability = Math.min(1, Math.max(0, reliability));
      recordLiveStationVisit(state, stop.id, visitTick, arrivalReliability);
    } catch {
      // Malformed vehicle data never stops stop service.
    }
  }

  // FLT-029: payment only counts cargo that has driven at least one real tile since it was
  // loaded. Cargo that never moved (load then sell at one stop) earns no delivery payment.
  const carriedLots = tv.lots;
  const lotHasDriven = carriedLots.map((lot) => {
    if (leg && leg.distanceTiles > 0) return true;
    const trip = runtime.transferWorld.trips[lot.id];
    if (!trip) return false;
    return trip.legs.reduce((sum, entry) => sum + entry.distanceTiles, 0) > 0;
  });

  const capacity = tv.capacity;
  let refill: Record<string, number> | undefined;
  if (
    order.load === 'full' &&
    supply.producer &&
    supply.entries.length > 0 &&
    (capacity === undefined || capacity === null || capacity <= SETTINGS.stopCargoCap)
  ) {
    const carried = tv.lots[0]?.cargoId ?? null;
    const matching = supply.entries.filter(
      (entry) => carried === null || entry.lot.cargoId === carried,
    );
    if (matching.length > 0) {
      refill = {};
      for (const entry of matching) refill[entry.lot.cargoId] = entry.lot.amount;
    }
  }

  // TWN-014: linked town stops only accept town cargo when they cover at least 3 buildings
  // of their town. Below that gate nothing is sold and the cargo stays on the vehicle.
  let townStop: ReturnType<typeof liveTownStopInfo> = null;
  if (Array.isArray(state.towns) && state.townStops) {
    try {
      townStop = liveTownStopInfo(state, stop.id);
    } catch {
      townStop = null;
    }
  }

  // TWN-015: a live visit to a town-linked stop that accepts town demand records one
  // service visit for the town with the vehicle reliability. Dwell calls do not add a
  // second visit. The visit is recorded before the sale so this delivery already uses the
  // updated local rating.
  if (!isDwell && townStop !== null && townStop.acceptsTownDemand && arrivalReliability !== null) {
    try {
      const single = carriedLots.length === 1 ? carriedLots[0] : null;
      const amount = single ? Math.max(0, Math.floor(single.amount)) : 1;
      const visit: {
        tick: number;
        reliability: number;
        cargoId?: string;
        amount: number;
      } = { tick: visitTick, reliability: arrivalReliability, amount };
      if (single) visit.cargoId = single.cargoId;
      recordTownService(state, townStop.townId, visit);
    } catch {
      // Bad visit data never stops town stop service.
    }
  }

  const worldBeforeService = runtime.transferWorld;
  // Stop acceptance: only a linked industry whose recipes take the cargo, or a town-linked
  // stop that takes town demand for it, buys cargo. Any other stop has no buyer and sells
  // nothing. Accepted amounts are capped by the room left at the buyer, so payments cover
  // only the units actually accepted.
  let acceptFromVehicle: readonly string[] = [];
  let acceptUnits: Record<string, number> | undefined;
  let deliveryTypeId: string | null = null;
  let townDeliveryTownId: number | null = null;
  if (!isDwell && supply.typeId !== null) {
    const typeId = supply.typeId;
    deliveryTypeId = typeId;
    const units: Record<string, number> = {};
    const acceptedIds: string[] = [];
    for (const entry of aggregateLots(carriedLots)) {
      if (!runtimeAcceptsCargo(typeId, entry.cargoId)) continue;
      const room = runtimeRoom(state, typeId, entry.cargoId);
      if (room <= 0) continue;
      acceptedIds.push(entry.cargoId);
      units[entry.cargoId] = room;
    }
    acceptFromVehicle = acceptedIds;
    acceptUnits = acceptedIds.length > 0 ? units : undefined;
  } else if (!isDwell && townStop !== null) {
    townDeliveryTownId = townStop.acceptsTownDemand ? townStop.townId : null;
    if (townStop.acceptsTownDemand) {
      acceptFromVehicle = aggregateLots(carriedLots)
        .filter((entry) => cargoHasTownDemand(entry.cargoId))
        .map((entry) => entry.cargoId);
    }
  }

  const hub = hubForStop(stop.id, hubs);
  const hubBefore = hub ? hubStoreTotals(runtime.transferWorld.lots, hub.stopIds, runtime.transferWorld.companyId) : {};

  const result = serveHubStop(runtime.transferWorld, tv, {
    order: { load: order.load, waitTicks: order.waitTicks, cargoId: order.cargoId },
    stopId: stop.id,
    hubs,
    leg,
    acceptFromVehicle,
    acceptUnits,
    paymentVehicle: vehiclePaymentVehicle(vehicle),
    localSupply: supply.entries.map((entry) => entry.lot),
    refill,
    loading: {
      ticksPerCargoUnit: SETTINGS.loadingTicksPerCargoUnit,
      vehicleLength: Math.max(1, vehicle.units.length),
      platformLength: Math.max(1, stopDefinition?.tiles.length ?? 1),
      ticksPerExtraLength: SETTINGS.loadingTicksPerOverflowUnit,
    },
  });

  if (!result.ok) {
    const message = result.errors[0] ?? 'Stop service failed.';
    return isDwell
      ? { leave: true, alert: `Stop service failed: ${message}` }
      : { dwellTicks: SETTINGS.stationDwellTicks, dwellReason: 'dwell', alert: `Stop service failed: ${message}` };
  }

  // Cargo sold at a linked industry feeds its recipe inputs or consumer demand.
  if (deliveryTypeId !== null && result.sold.length > 0) {
    for (const sold of result.sold) {
      recordRuntimeDelivery(state, deliveryTypeId, sold.cargoId, sold.amount);
    }
  }
  // Cargo sold at a linked town stop feeds town demand. Mail and parcels go through
  // deliverMailToTown inside deliverToTownStop; other cargo uses TWN-003 town demand.
  if (townDeliveryTownId !== null && result.sold.length > 0) {
    for (const sold of result.sold) {
      deliverToTownStop(state, stop.id, sold.cargoId, sold.amount, {
        minCoveredBuildings: TOWN_STOP_RULES.minTownBuildings,
      });
    }
  }

  runtime.transferVehicles.set(vehicle.id, result.vehicle);
  runtime.transferWorld = result.world;
  syncVehicleCargo(vehicle, result.vehicle.lots);
  // Only sold lots that drove a real leg pay. Each payment maps to its sold lot through
  // paymentLotIds, so cargo that never moved earns nothing.
  let payable = 0;
  for (let i = 0; i < result.payments.length; i++) {
    const lotId = result.paymentLotIds[i];
    const index = carriedLots.findIndex((lot) => lot.id === lotId);
    if (index < 0 || lotHasDriven[index] === false) continue;
    payable += result.payments[i].payment;
  }
  // Town deliveries apply the TWN-003 town payment factor to the driven base payment.
  if (townDeliveryTownId !== null && payable > 0) {
    payable = townDemandPayment(state, townDeliveryTownId, payable).payment;
  }
  // ECO-019: the economic cycle price multiplier for the current game day scales the
  // delivery payment: a boom pays more, a downturn pays less, a normal day pays the base.
  if (payable > 0) payable = cycleCargoPayment(payable, state.day);
  bookDelivery(state, vehicle, payable, stop);
  // A booked delivery updates company milestone counters and applies unlocks right away.
  if (payable > 0) applyLiveDeliveryMilestones(state, runtime.milestones);
  // ECO-014: sold cargo is a live delivery for active contracts. Each cargo type advances
  // its cargo goal; a boat sale counts one sea delivery for the stop visit. Completion
  // pays one contract_reward ledger row and adds the contract id and vehicle unlock.
  if (result.sold.length > 0) {
    recordLiveContractDelivery(state, {
      transport: vehicle.transport,
      sales: result.sold,
      day: state.day,
    });
  }

  // Take loaded recipe outputs and by-products off the linked industry's recipe store.
  if (station && supply.typeId !== null && supply.entries.length > 0) {
    const hubAfter = hub
      ? hubStoreTotals(result.world.lots, hub.stopIds, result.world.companyId)
      : {};
    const loadedByCargo = new Map<string, number>();
    for (const entry of result.loaded) {
      loadedByCargo.set(entry.cargoId, (loadedByCargo.get(entry.cargoId) ?? 0) + entry.amount);
    }
    for (const entry of supply.entries) {
      const cargoId = entry.lot.cargoId;
      const loaded = loadedByCargo.get(cargoId) ?? 0;
      if (loaded <= 0) continue;
      const hubUsed = Math.max(0, (hubBefore[cargoId] ?? 0) - (hubAfter[cargoId] ?? 0));
      const worldBefore = publicLocalUnits(worldBeforeService.lots, stop.id, cargoId);
      const worldAfter = publicLocalUnits(result.world.lots, stop.id, cargoId);
      const worldUsed = Math.max(0, worldBefore - worldAfter);
      const localUsed = Math.min(entry.lot.amount, Math.max(0, loaded - hubUsed - worldUsed));
      if (localUsed > 0) {
        takeProductionOutput(state, supply.typeId, cargoId, localUsed);
      }
    }
  }

  if (!isDwell) {
    runtime.lastVisit.set(vehicle.id, { tick: visitTick, tile: copyTile(stop.tile) });
  }

  const waitingFull = result.waitingForFullLoad && order.load === 'full';
  if (isDwell) {
    return waitingFull
      ? { dwellTicks: 0, dwellReason: 'fullLoad', alert: null }
      : { leave: true, dwellTicks: Math.max(0, result.dwellTicks), dwellReason: 'dwell', alert: null };
  }
  return waitingFull
    ? { dwellTicks: 0, dwellReason: 'fullLoad', alert: null }
    : { dwellTicks: Math.max(0, result.dwellTicks), dwellReason: 'dwell', alert: null };
}

// A stop takes a bay queue only when the live stop kind fits the vehicle transport. Legacy
// routes to a mismatched stop kind keep the old unqueued service so saves and tests do not
// break.
function usesStopBayQueue(
  definitions: readonly Stop[],
  vehicle: VehicleState,
  stopId: number,
): boolean {
  const definition = definitions.find((candidate) => candidate.id === stopId);
  return (
    !!definition &&
    definition.kind === STOP_KIND_FOR_TRANSPORT[vehicle.transport] &&
    definition.bays >= 1
  );
}

function stopBayWaitAlert(stop: StopInfo): string {
  const place = stop.kind === 'rail_station' ? `station ${stop.id}` : `stop ${stop.id}`;
  return `Waiting for a free bay at ${place}.`;
}

function serveLiveStopArrival(
  ctx: SimContext,
  definitions: readonly Stop[],
  request: StopArrivalRequest,
): LiveStopOutcome {
  const state = ctx.state;
  const vehicle = request.vehicle;
  const stop = request.stop;
  if (!usesStopBayQueue(definitions, vehicle, stop.id)) {
    return serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, false);
  }
  let entry = getQueueEntry(state, stop.id, vehicle.id);
  if (entry?.status === 'servicing') {
    // A stale bay from an earlier visit: free it and take a place in line again.
    const released = releaseBay(state, stop.id, vehicle.id);
    if (!released.ok) abandonBay(state, stop.id, vehicle.id);
    entry = null;
  }
  if (!entry) {
    const requested = requestBay(state, stop.id, vehicle.transport, vehicle.id, {
      arrivedTick: currentTick(state),
    });
    if (!requested.ok) {
      return {
        dwellTicks: 0,
        dwellReason: 'fullLoad',
        alert: `Stop bay request failed: ${requested.error}`,
      };
    }
    entry = getQueueEntry(state, stop.id, vehicle.id) ?? requested.entry ?? null;
  }
  if (entry?.status === 'waiting') {
    return {
      dwellTicks: 0,
      dwellReason: 'fullLoad',
      alert: stopBayWaitAlert(stop),
    };
  }
  if (!entry) {
    return serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, false);
  }
  const begun = beginService(state, stop.id, vehicle.id);
  if (!begun.ok) {
    abandonBay(state, stop.id, vehicle.id);
    return {
      dwellTicks: 0,
      dwellReason: 'fullLoad',
      alert: `Stop bay service failed: ${begun.error}`,
    };
  }
  return serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, false);
}

function serveLiveStopDwell(
  ctx: SimContext,
  definitions: readonly Stop[],
  request: StopDwellRequest,
): StopDwellOutcome | void {
  const state = ctx.state;
  const vehicle = request.vehicle;
  const stop = request.stop;
  if (!usesStopBayQueue(definitions, vehicle, stop.id)) {
    if (vehicle.dwellReason !== 'fullLoad') return undefined;
    return serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, true);
  }
  const runtime = ctx.fleet ?? (ctx.fleet = createLiveFleetRuntime(state));
  const cached = runtime.stopQueueCache.get(vehicle.id);
  const entry =
    cached && cached.stopId === stop.id
      ? cached
      : getQueueEntry(state, stop.id, vehicle.id);
  if (!entry) {
    return serveLiveStopArrival(ctx, definitions, request);
  }
  if (entry.status === 'waiting') {
    return {
      dwellTicks: 0,
      dwellReason: 'fullLoad',
      alert: stopBayWaitAlert(stop),
    };
  }
  if (entry.status === 'reserved') {
    const begun = beginService(state, stop.id, vehicle.id);
    if (!begun.ok) {
      abandonBay(state, stop.id, vehicle.id);
      return { leave: true, alert: `Stop bay service failed: ${begun.error}` };
    }
    return serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, false);
  }
  if (vehicle.dwellReason === 'fullLoad') {
    const outcome = serveLiveStopCore(ctx, definitions, vehicle, request.order, stop, true);
    if (outcome.leave === true || outcome.dwellReason !== 'fullLoad') {
      const released = releaseBay(state, stop.id, vehicle.id);
      if (!released.ok) abandonBay(state, stop.id, vehicle.id);
      return { ...outcome, leave: true };
    }
    return outcome;
  }
  if (vehicle.dwellTicks > 0) return undefined;
  const released = releaseBay(state, stop.id, vehicle.id);
  if (!released.ok) abandonBay(state, stop.id, vehicle.id);
  return { leave: true, alert: null };
}

// Drop queue entries for vehicles that are no longer dwelling at that stop, or whose stop or
// order disappeared. This keeps bays from staying occupied after route edits or stop removal.
function reconcileLiveStopBays(
  ctx: SimContext,
  infos: readonly StopInfo[],
  runtime: LiveFleetRuntime,
): void {
  const state = ctx.state;
  runtime.stopQueueCache.clear();
  if (!runtime.queueNormalized) {
    runtime.queueNormalized = true;
    if (state.stopQueues !== undefined) syncStopQueues(state);
  }
  const snapshot = readStopQueue(state);
  if (!snapshot || snapshot.entries.length === 0) return;
  const vehiclesById = new Map(state.vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const infosById = new Map(infos.map((info) => [info.id, info]));
  const routesById = new Map(state.routes.map((route) => [route.id, route]));
  for (const entry of snapshot.entries) {
    const vehicle = vehiclesById.get(entry.vehicleId);
    const info = infosById.get(entry.stopId);
    let stale = !vehicle || !info || vehicle.status !== 'dwelling';
    if (!stale && vehicle && info) {
      if (vehicle.tile.x !== info.entryTile.x || vehicle.tile.y !== info.entryTile.y) stale = true;
      const route = routesById.get(vehicle.routeId as number);
      const order = route?.orders[vehicle.currentOrder];
      if (!route || !order || order.stopId !== entry.stopId) stale = true;
    }
    if (stale) {
      abandonBay(state, entry.stopId, entry.vehicleId);
    } else {
      runtime.stopQueueCache.set(entry.vehicleId, {
        stopId: entry.stopId,
        status: entry.status,
      });
    }
  }
}

function createLiveStopService(ctx: SimContext, definitions: readonly Stop[]): StopService {
  return {
    arrive(request: StopArrivalRequest): StopArrivalOutcome {
      return serveLiveStopArrival(ctx, definitions, request);
    },
    dwell(request: StopDwellRequest): StopDwellOutcome | void {
      return serveLiveStopDwell(ctx, definitions, request);
    },
  };
}

// --- FLT-054: live day-rollover fleet maintenance (auto-replace, maintain-count, service) ---

function sameServiceTile(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

function tileAtServiceDepot(tile: TileCoord, depot: Depot, entryTile: TileCoord): boolean {
  if (sameServiceTile(tile, entryTile) || sameServiceTile(tile, depot.tile)) return true;
  return Array.isArray(depot.tiles) && depot.tiles.some((point) => sameServiceTile(point, tile));
}

function serviceAlertMessage(error: string): string {
  return `Service needed: ${error}`;
}

// Live depots for rail, boat and air transport outside the legacy road depot list. The
// auto-replace and maintain-count runtime reads these through AutoReplaceOptions.fleetDepots.
function liveExtraFleetDepots(state: GameState): Depot[] {
  const depots: Depot[] = [];
  const copyTiles = (raw: unknown, anchor: TileCoord): TileCoord[] => {
    const tiles: TileCoord[] = [{ x: anchor.x, y: anchor.y }];
    if (!Array.isArray(raw)) return tiles;
    for (const point of raw) {
      if (
        !point ||
        typeof point !== 'object' ||
        !Number.isInteger((point as TileCoord).x) ||
        !Number.isInteger((point as TileCoord).y)
      ) {
        continue;
      }
      const tile = point as TileCoord;
      if (!tiles.some((entry) => sameServiceTile(entry, tile))) {
        tiles.push({ x: tile.x, y: tile.y });
      }
    }
    return tiles;
  };
  try {
    for (const record of listRailDepots(state)) {
      const tiles = copyTiles(record.tiles, record.tile);
      // The track tile counts as depot parking too, so a train on it is seen as at the depot.
      for (const point of record.trackTiles ?? []) {
        if (!point || !Number.isInteger(point.x) || !Number.isInteger(point.y)) continue;
        if (!tiles.some((entry) => sameServiceTile(entry, point))) {
          tiles.push({ x: point.x, y: point.y });
        }
      }
      depots.push({
        id: record.id,
        kind: 'rail_depot',
        tile: { x: record.tile.x, y: record.tile.y },
        orientation: 0,
        tiles,
      });
    }
    for (const dock of listDocks(state)) {
      if (dock.kind !== 'boatyard') continue;
      depots.push({
        id: dock.id,
        kind: 'boatyard',
        tile: { x: dock.tile.x, y: dock.tile.y },
        orientation: 0,
        tiles: copyTiles(dock.tiles, dock.tile),
      });
    }
    for (const airport of listAirports(state)) {
      if (airport.kind !== 'hangar') continue;
      depots.push({
        id: airport.id,
        kind: 'hangar',
        tile: { x: airport.tile.x, y: airport.tile.y },
        orientation: 0,
        tiles: copyTiles(airport.tiles, airport.tile),
      });
    }
  } catch {
    // Malformed depot records never stop the day rollover.
  }
  return depots;
}

function copyServiceDepot(depot: Depot): Depot {
  const tiles: TileCoord[] = [{ x: depot.tile.x, y: depot.tile.y }];
  if (Array.isArray(depot.tiles)) {
    for (const tile of depot.tiles) {
      if (!tiles.some((entry) => sameServiceTile(entry, tile))) tiles.push({ x: tile.x, y: tile.y });
    }
  }
  return {
    id: depot.id,
    kind: depot.kind,
    tile: { x: depot.tile.x, y: depot.tile.y },
    orientation: depot.orientation,
    tiles,
  };
}

function serviceResumeOrder(vehicle: VehicleState): number {
  return Number.isInteger(vehicle.currentOrder) && vehicle.currentOrder >= -1 ? vehicle.currentOrder : -1;
}

// Clamp a saved route order index to the vehicle's current route plan, so a route edit during a
// service trip can never leave an out-of-range currentOrder on the vehicle.
function resumeOrderForRoute(state: GameState, vehicle: VehicleState, resumeOrder: number): number {
  if (vehicle.routeId === null) return -1;
  const route = Array.isArray(state.routes)
    ? state.routes.find((entry) => entry.id === vehicle.routeId)
    : undefined;
  const count = route && Array.isArray(route.orders) ? route.orders.length : 0;
  if (count <= 0) return -1;
  const value = Number.isInteger(resumeOrder) ? resumeOrder : -1;
  return Math.min(Math.max(-1, value), count - 1);
}

function startServiceHeading(
  runtime: LiveFleetRuntime,
  vehicle: VehicleState,
  depot: Depot,
  entryTile: TileCoord,
  resumeOrder: number,
): ServiceHeadingTrip {
  const order: RouteOrder = {
    id: runtime.nextServiceOrderId,
    stopId: depot.id,
    tile: { x: depot.tile.x, y: depot.tile.y },
    target: 'depot',
    load: 'noLoad',
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  };
  runtime.nextServiceOrderId -= 1;
  const trip: ServiceHeadingTrip = {
    kind: 'heading',
    depot: copyServiceDepot(depot),
    entryTile: { x: entryTile.x, y: entryTile.y },
    order,
    resumeOrder: Math.max(-1, Math.trunc(resumeOrder)),
  };
  runtime.serviceTrips.set(vehicle.id, trip);
  return trip;
}

// Put a vehicle that was heading to a depot back on its route at the saved order index.
function restoreServiceRoute(
  state: GameState,
  runtime: LiveFleetRuntime,
  vehicle: VehicleState,
  trip: ServiceHeadingTrip,
): void {
  if (vehicle.routeId === null) return;
  setVehicleOrderIndex(vehicle, runtime.machines, resumeOrderForRoute(state, vehicle, trip.resumeOrder));
}

function clearServiceTrip(
  state: GameState,
  runtime: LiveFleetRuntime,
  vehicle: VehicleState,
  trip: ServiceTrip | null,
  restoreRoute: boolean,
): void {
  if (!trip) return;
  runtime.serviceTrips.delete(vehicle.id);
  if (trip.kind === 'heading') {
    if (restoreRoute) restoreServiceRoute(state, runtime, vehicle, trip);
  } else if (vehicle.alert === trip.message) {
    vehicle.alert = null;
  }
}

// Show a service alert unless a more urgent alert (breakdown or a route issue) is visible.
function setNoDepotAlert(vehicle: VehicleState, message: string, previous: ServiceTrip | null): void {
  if (
    vehicle.alert === null ||
    (previous !== null && previous.kind === 'noDepot' && vehicle.alert === previous.message)
  ) {
    vehicle.alert = message;
  }
}

// FLT-054: on the day rollover, a vehicle past its service threshold heads to the nearest
// reachable depot of its transport kind through a temporary depot order. A vehicle with no
// reachable depot keeps its route and gets a service alert, so it never softlocks.
function markServiceIntervals(
  ctx: SimContext,
  runtime: LiveFleetRuntime,
  vehicles: readonly VehicleState[],
): void {
  const state = ctx.state;
  const present = new Set<number>();
  for (const vehicle of vehicles) present.add(vehicle.id);
  for (const id of [...runtime.serviceTrips.keys()]) {
    if (!present.has(id)) runtime.serviceTrips.delete(id);
  }
  for (const vehicle of vehicles) {
    if (vehicle.status === 'sold') {
      runtime.serviceTrips.delete(vehicle.id);
      continue;
    }
    const existing = runtime.serviceTrips.get(vehicle.id) ?? null;
    if (vehicle.status === 'paused' || vehicle.status === 'servicing' || vehicle.status === 'queued') {
      // Parked, in a depot job or waiting for a bay: leave the vehicle and its trip alone.
      continue;
    }
    if (!isPastServiceThreshold(vehicle)) {
      clearServiceTrip(state, runtime, vehicle, existing, true);
      continue;
    }
    const resumeOrder =
      existing !== null && existing.kind === 'heading'
        ? existing.resumeOrder
        : resumeOrderForRoute(state, vehicle, serviceResumeOrder(vehicle));
    const found = findNearestServiceDepot(state, vehicle);
    if (!found.ok) {
      if (existing !== null && existing.kind === 'heading') {
        clearServiceTrip(state, runtime, vehicle, existing, true);
      }
      const message = serviceAlertMessage(found.error);
      runtime.serviceTrips.set(vehicle.id, { kind: 'noDepot', message });
      setNoDepotAlert(vehicle, message, existing);
      continue;
    }
    if (vehicle.routeId === null) {
      // A vehicle with no route cannot drive to a depot. Reset it in place when it is already
      // parked at one; otherwise keep a clear service alert without touching its state.
      if (tileAtServiceDepot(vehicle.tile, found.depot, found.entryTile)) {
        clearServiceTrip(state, runtime, vehicle, existing, true);
        applyServiceReset(vehicle);
      } else {
        const message = `Service needed: ${vehicle.name} has no route to reach depot ${found.depot.id}.`;
        runtime.serviceTrips.set(vehicle.id, { kind: 'noDepot', message });
        setNoDepotAlert(vehicle, message, existing);
      }
      continue;
    }
    if (
      existing !== null &&
      existing.kind === 'heading' &&
      existing.depot.id === found.depot.id &&
      sameServiceTile(existing.entryTile, found.entryTile)
    ) {
      // Still heading to the same reachable depot.
      continue;
    }
    if (existing !== null && existing.kind === 'noDepot' && vehicle.alert === existing.message) {
      vehicle.alert = null;
    }
    startServiceHeading(
      runtime,
      vehicle,
      found.depot,
      found.entryTile,
      resumeOrderForRoute(state, vehicle, resumeOrder),
    );
  }
}

// FLT-054: after a live tick, finish a service trip when the vehicle parked at the depot, or
// keep the no-depot service alert visible while the vehicle runs its normal route.
function advanceServiceTrips(state: GameState, runtime: LiveFleetRuntime, vehicle: VehicleState): void {
  const trip = runtime.serviceTrips.get(vehicle.id);
  if (!trip) return;
  if (vehicle.status === 'sold') {
    runtime.serviceTrips.delete(vehicle.id);
    return;
  }
  if (trip.kind === 'heading') {
    if (vehicle.status === 'idle' && tileAtServiceDepot(vehicle.tile, trip.depot, trip.entryTile)) {
      runtime.serviceTrips.delete(vehicle.id);
      applyServiceReset(vehicle);
      restoreServiceRoute(state, runtime, vehicle, trip);
    }
    return;
  }
  if (!isPastServiceThreshold(vehicle)) {
    runtime.serviceTrips.delete(vehicle.id);
    if (vehicle.alert === trip.message) vehicle.alert = null;
    return;
  }
  if (vehicle.alert === null || vehicle.alert === trip.message) vehicle.alert = trip.message;
}

// Advance the live fleet by one tick. The legacy truck mirror is ticked by advanceTruck and is
// skipped here.
export function tickLiveFleet(
  ctx: SimContext,
  mirror: VehicleState | null,
  dayRolled: boolean,
): void {
  const state = ctx.state;
  const runtime = ctx.fleet ?? (ctx.fleet = createLiveFleetRuntime(state));
  let vehicles = state.vehicles.filter((vehicle) => !mirror || vehicle.id !== mirror.id);

  // A new tick clears truck road flow and refreshes the congestion view from it. Truck steps
  // during this tick feed the new counts. Missing or bad counters still start a fresh flow
  // tick without throwing.
  const rawRoadTick = state.day * SETTINGS.ticksPerDay + state.tickInDay;
  beginTruckRoadTick(
    runtime.truckRoad,
    Number.isInteger(rawRoadTick) && rawRoadTick >= 0 ? rawRoadTick : undefined,
  );

  // Rail blocks and trains are per rail version; a road edit does not change it (FLT-036).
  syncRailRuntime(runtime, state);
  reconcileRailBlocks(runtime, vehicles);

  // Paid refits finish at their ready tick, every tick.
  advanceRefits(state);

  // Counters every tick: unit age ticks for every non-mirror vehicle.
  for (const vehicle of vehicles) {
    for (const unit of vehicle.units) unit.ageTicks += 1;
  }

  // Day rollover: running costs, wear and one reliability check per vehicle.
  // ECO-011 insolvency rule: daily costs stop at zero; there is no forced sale. When cash
  // cannot cover a vehicle's daily running cost, only the cash on hand is charged (and only
  // that amount is added to runningCostTotal), so running costs never take cash below zero.
  // The vehicle stays in the fleet; new income adds to cash as usual and the player recovers.
  if (dayRolled) {
    for (const vehicle of vehicles) {
      if (vehicle.status === 'sold') continue;
      const baseCost = fleetVehicleRunningCostPerDay(vehicle);
      const cost = vehicle.status === 'paused' ? baseCost / 2 : baseCost;
      if (cost > 0) {
        const charge = Math.min(cost, Math.max(0, state.money));
        if (charge > 0) {
          state.money -= charge;
          vehicle.runningCostTotal += charge;
        }
      }
      const distance = runtime.dayDistance.get(vehicle.id) ?? 0;
      runtime.dayDistance.set(vehicle.id, 0);
      try {
        applyVehicleWear(vehicle, SETTINGS.ticksPerDay, distance);
      } catch {
        // Leave malformed units alone.
      }
    }
    // One deterministic reliability check per non-mirror vehicle on this day. Each vehicle
    // is checked on its own so malformed data or an unknown type never skips the check for
    // the rest of the fleet.
    for (const vehicle of vehicles) {
      if (vehicle.status === 'sold') continue;
      try {
        const checked = { ...state, vehicles: [vehicle] } as GameState;
        runReliabilityCheck(checked, state.day, { registry: LIVE_VEHICLE_REGISTRY });
      } catch {
        // Malformed vehicle data never breaks the tick.
      }
    }
    // FLT-054: once per day rollover, run auto-replace rules and maintain-count on the live
    // fleet. A malformed rule book or a failed action never stops the tick.
    const autoOptions: AutoReplaceOptions = { fleetDepots: liveExtraFleetDepots(state) };
    try {
      runAutoReplace(state, autoOptions);
    } catch {
      // Malformed auto-replace data never breaks the tick.
    }
    try {
      runMaintainCount(state, autoOptions);
    } catch {
      // Malformed maintain-count data never breaks the tick.
    }
    // Rules and maintain-count can replace, sell or buy vehicles: tick today's live fleet.
    vehicles = state.vehicles.filter((vehicle) => !mirror || vehicle.id !== mirror.id);
    // Service intervals: a vehicle past its service threshold starts heading to the nearest
    // reachable depot; a vehicle with no reachable depot gets an alert and keeps its route.
    markServiceIntervals(ctx, runtime, vehicles);
  }

  // Hub store cargo ages by one tick.
  if (runtime.transferWorld.lots.length > 0) {
    runtime.transferWorld = ageHubStoreCargo(runtime.transferWorld, 1);
  }

  const { infos, definitions } = collectLiveStops(state);
  reconcileLiveStopBays(ctx, infos, runtime);
  const roadWorld: StateMachineWorld = {
    mapSize: state.mapSize,
    roads: state.roads,
    stops: [...infos, ...collectLiveDepotStops(state)],
    version: ctx.graphVersion,
    data: { state, rail: runtime },
  };
  // Trains follow the rail graph version: a road edit bumps ctx.graphVersion but must not
  // replan trains. Rail edits bump state.rail.graphVersion.
  const railWorld: StateMachineWorld = { ...roadWorld, version: stateRailVersion(state) };
  const options: StateMachineOptions = {
    handlers: { ...DEFAULT_MOVEMENT_HANDLERS, truck: runtime.truckMovement },
    ticksPerSecond: SETTINGS.ticksPerSecond,
    stopService: createLiveStopService(ctx, definitions),
  };

  const beforeTiles = new Map<number, TileCoord>();
  runtime.arrivedThisTick.clear();
  for (const vehicle of vehicles) {
    beforeTiles.set(vehicle.id, { x: vehicle.tile.x, y: vehicle.tile.y });
    runtime.tickStartTile.set(vehicle.id, { x: vehicle.tile.x, y: vehicle.tile.y });
  }

  const fleet = { routes: state.routes as readonly Route[], groups: state.groups };
  for (const vehicle of vehicles) {
    const world = vehicle.transport === 'train' ? railWorld : roadWorld;
    const trip = runtime.serviceTrips.get(vehicle.id);
    const heading = trip !== undefined && trip.kind === 'heading' ? trip : null;
    const onServiceTrip =
      heading !== null
        ? tickVehicleOnTemporaryOrders(vehicle, [heading.order], runtime.machines, world, options)
        : false;
    if (onServiceTrip && heading !== null) {
      // The temporary order runs at index 0; keep the saved route order index on the vehicle
      // while it heads to the depot, so save validation and a reload see its real route progress.
      vehicle.currentOrder = resumeOrderForRoute(state, vehicle, heading.resumeOrder);
    } else {
      tickFleet([vehicle], fleet, runtime.machines, world, options);
    }
    advanceServiceTrips(state, runtime, vehicle);
  }

  // Mileage follows real tile movement; it feeds daily wear. Real driven tiles also add up to
  // the next stop leg (FLT-029). A vehicle served at a stop this tick already counted its
  // arrival tick in the leg, so it is not added a second time.
  for (const vehicle of vehicles) {
    const before = beforeTiles.get(vehicle.id);
    if (!before) continue;
    const distance = Math.abs(vehicle.tile.x - before.x) + Math.abs(vehicle.tile.y - before.y);
    if (distance <= 0) continue;
    for (const unit of vehicle.units) unit.mileage += distance;
    runtime.dayDistance.set(vehicle.id, (runtime.dayDistance.get(vehicle.id) ?? 0) + distance);
    if (!runtime.arrivedThisTick.has(vehicle.id)) {
      runtime.legDriven.set(vehicle.id, (runtime.legDriven.get(vehicle.id) ?? 0) + distance);
    }
  }
}
