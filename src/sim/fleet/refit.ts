// Vehicle refit and cargo class compatibility for every transport kind. Plain TypeScript, no
// Three.js. Rules follow the FLT-015 fleet design (sections 3.4, 3.5 and the section 12
// amendment for VEH-006):
//
// - Trucks refit at a road depot, planes at a hangar, boats at a boatyard and trains at a rail
//   depot (DEPOT_KIND_FOR_TRANSPORT). A refit happens to one unit: the single unit of a truck,
//   plane or boat, or one wagon of a train behind the locomotive.
// - A refit changes the unit to another vehicle type of the same transport that carries the
//   wanted cargo class. Capacity and cargo compatibility come from the new type, so both update
//   when the refit finishes. A target type can be named directly, or the cheapest compatible
//   type for a cargo class is picked. A unit that already carries the class cannot be refit for
//   the same class without naming a target type.
// - Cost in whole dollars = handling fee for the transport + the positive price difference
//   between the target and current type. A cheaper target gives no refund; the fee still
//   applies. Refit time is a whole number of ticks by transport (REFIT_RULES.ticks).
// - Starting a refit takes the cost from GameState.money, appends one `upgrade` ledger entry
//   with the vehicle ID as refId (ECO-001 recordUpgradeExpense) and parks the vehicle at the
//   depot in status `servicing`. When the time is up, advanceRefits(state) applies the unit
//   type changes and restores the previous status.
// - In-transit and busy vehicles cannot be refitted: driving, a live path or progress, dwelling
//   or queued at a stop, already servicing, or parked away from the chosen depot. Cargo stays
//   on the unit only when the new type can carry it and has room.
//
// State shape: v8 GameState has no typed field for refit jobs. Active jobs live in the optional
// extra root field `refits` (RefitJob[]), and every job ID comes from GameState.nextId. v8
// validation preserves extra fields and JSON saves keep them, so in-progress jobs round-trip
// through Simulation.loadState today; a finished refit only changes existing unit type IDs and
// therefore saves through v8 as it is. The legacy single truck (GameState.truck and its mirror
// vehicle) uses the old truck rules and cannot be refitted; fleet trucks bought with FLT-002 can.

import { CARGO_BY_ID } from '../../data/cargo/catalog';
import { getOrientation, isOrientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import { isTrainLocoType, isTrainWagonType } from '../../data/vehicles/types';
import { LEDGER_NOTE_MAX, recordUpgradeExpense } from '../economy/ledger';
import type { ActionResult, GameState, LedgerEntry, TileCoord } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import { FLEET_VEHICLE_REGISTRY } from './actions';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import { findTruckMirror, getLiveTruckView, syncFleetTruck } from './state';
import { canCarryCargoClass, getVehicleCapacity } from './stats';
import {
  CARGO_CLASSES,
  isCargoClass,
  isDepotKind,
  isTransportKind,
  type CargoClass,
  type Depot,
  type DepotKind,
  type TransportKind,
  type VehicleState,
} from './types';

export interface RefitRules {
  // Fixed handling fee per refit in whole dollars, by transport.
  fees: Record<TransportKind, number>;
  // Ticks the vehicle waits in `servicing` before the refit applies, by transport.
  ticks: Record<TransportKind, number>;
}

export const REFIT_RULES: Readonly<RefitRules> = {
  fees: { truck: 200, train: 250, plane: 600, boat: 500 },
  ticks: { truck: 10, train: 15, plane: 30, boat: 25 },
};

// Vehicle statuses a refit can start from. The previous status comes back when it finishes.
export type RefitStartStatus = 'idle' | 'paused' | 'waitingForRoute';

// One unit type change applied when a refit finishes.
export interface RefitChange {
  unitId: number;
  fromTypeId: string;
  toTypeId: string;
}

// An active refit job. Jobs live on GameState as the optional extra field `refits`.
export interface RefitJob {
  id: number;
  vehicleId: number;
  depotId: number;
  transport: TransportKind;
  changes: RefitChange[];
  // Whole dollars paid when the job started.
  cost: number;
  // Status restored on completion (idle, paused or waitingForRoute).
  previousStatus: RefitStartStatus;
  // Absolute tick the job started: day * SETTINGS.ticksPerDay + tickInDay.
  startedTick: number;
  // Absolute tick the job finishes.
  readyTick: number;
  durationTicks: number;
}

// What a refit will cost, how long it takes and which units change. No state is changed.
export interface RefitQuote {
  vehicleId: number;
  depotId: number;
  transport: TransportKind;
  changes: RefitChange[];
  cost: number;
  durationTicks: number;
  readyTick: number;
}

export interface RefitVehicleRequest {
  vehicleId: number;
  depotId: number;
  // Cargo class the refitted unit must carry. When targetTypeId is missing, the cheapest other
  // type of the same transport that carries this class is picked.
  cargoClass?: CargoClass;
  // Vehicle or wagon type to refit into. Missing picks the cheapest compatible type for cargoClass.
  targetTypeId?: string;
  // Trains only: 0-based wagon index behind the locomotive (unit index wagonIndex + 1).
  wagonIndex?: number;
  // Optional ledger note for the upgrade expense.
  note?: string;
}

export interface RefitOptions {
  // Vehicle type registry. Default: FLEET_VEHICLE_REGISTRY (trucks and rail).
  registry?: VehicleRegistry;
  // Extra depots with kinds for rail depots, hangars and boatyards. Legacy GameState.depots
  // entries are always road depots. When an ID is in both lists, this list wins.
  fleetDepots?: readonly Depot[];
}

export interface RefitActionResult extends ActionResult {
  // Preview of a valid refit. Set on checks and on a started refit.
  quote?: RefitQuote;
  // Active job created by startRefit.
  job?: RefitJob;
  // Ledger line appended by startRefit.
  entry?: LedgerEntry;
  // Cost, duration and finish tick. Set when the request is otherwise valid; cost is also set
  // when the funds are short.
  cost?: number;
  durationTicks?: number;
  readyTick?: number;
}

export interface VehicleCargoFit {
  // Cargo classes any unit of the vehicle can carry, in CARGO_CLASSES order.
  cargoClasses: CargoClass[];
  // Total cargo units across all units. Locomotives add 0.
  capacity: number;
  // Capacity per cargo class: each unit adds its capacity to every class it can carry.
  capacityByClass: Record<CargoClass, number>;
}

// The job list lives on the state as an optional extra field until a save bump owns it.
type RefitHolder = GameState & { refits?: unknown };

interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  orientation: number;
  entry: TileCoord;
  tiles: TileCoord[];
  legacy: boolean;
}

interface RefitPlan {
  ok: true;
  vehicle: VehicleState;
  depot: ResolvedDepot;
  transport: TransportKind;
  changes: RefitChange[];
  cost: number;
  durationTicks: number;
  readyTick: number;
  previousStatus: RefitStartStatus;
  note: string | undefined;
}

interface RefitFailure {
  ok: false;
  error: string;
  cost?: number;
}

type RefitPlanResult = RefitPlan | RefitFailure;

function fail(error: string, extra?: { cost?: number }): RefitFailure {
  return { ok: false, error, ...extra };
}

// --- Small guards ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRefitStartStatus(status: unknown): status is RefitStartStatus {
  return status === 'idle' || status === 'paused' || status === 'waitingForRoute';
}

function isRegistryLike(value: unknown): value is VehicleRegistry {
  if (!isRecord(value)) return false;
  const byId = value.byId;
  return (
    Array.isArray(value.types) &&
    typeof byId === 'object' &&
    byId !== null &&
    typeof (byId as { get?: unknown }).get === 'function'
  );
}

function tileEquals(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

function isUsableTile(value: unknown): value is TileCoord {
  return isRecord(value) && isWholeNumber(value.x) && isWholeNumber(value.y);
}

// --- Time ---

// Absolute game tick from day and tickInDay. The day rolls over every SETTINGS.ticksPerDay ticks.
export function getGameTick(state: Pick<GameState, 'day' | 'tickInDay'>): number {
  return state.day * SETTINGS.ticksPerDay + state.tickInDay;
}

// --- Cargo compatibility ---

// Cargo classes and capacity of a saved vehicle, read from the types of its units.
export function getVehicleCargoFit(
  vehicle: Pick<VehicleState, 'units'>,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): VehicleCargoFit {
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units)) {
    throw new Error('Vehicle units must be a list.');
  }
  const capacityByClass = {} as Record<CargoClass, number>;
  for (const cls of CARGO_CLASSES) capacityByClass[cls] = 0;
  let capacity = 0;
  for (const unit of vehicle.units) {
    if (!isRecord(unit) || !isNonEmptyString(unit.typeId)) {
      throw new Error('Vehicle unit needs a type ID.');
    }
    const type = registry.byId.get(unit.typeId);
    if (!type) throw new Error(`Unknown vehicle type: ${unit.typeId}.`);
    if (isTrainLocoType(type)) continue;
    const unitCapacity = getVehicleCapacity(type);
    capacity += unitCapacity;
    for (const cls of type.cargoClasses) capacityByClass[cls] += unitCapacity;
  }
  const cargoClasses = CARGO_CLASSES.filter((cls) => capacityByClass[cls] > 0);
  return { cargoClasses, capacity, capacityByClass };
}

// --- Depot resolution ---

// Extra depots come from callers, so a malformed entry is ignored instead of throwing.
function isUsableFleetDepot(value: unknown): value is Depot {
  if (!isRecord(value)) return false;
  const tile = value.tile;
  return (
    isPositiveInt(value.id) &&
    isDepotKind(value.kind) &&
    isRecord(tile) &&
    isWholeNumber(tile.x) &&
    isWholeNumber(tile.y) &&
    isOrientation(value.orientation)
  );
}

function entryTile(tile: TileCoord, orientation: unknown): TileCoord {
  if (!isOrientation(orientation)) return { x: tile.x, y: tile.y };
  const info = getOrientation(orientation);
  return { x: tile.x + info.dx, y: tile.y + info.dy };
}

function collectDepotTiles(found: Depot, tile: TileCoord): TileCoord[] {
  const tiles: TileCoord[] = [{ x: tile.x, y: tile.y }];
  const rawTiles: unknown = found.tiles;
  if (Array.isArray(rawTiles)) {
    for (const raw of rawTiles) {
      if (!isUsableTile(raw)) continue;
      const candidate = { x: raw.x, y: raw.y };
      if (!tiles.some((t) => tileEquals(t, candidate))) tiles.push(candidate);
    }
  }
  return tiles;
}

function resolveDepot(
  game: GameState,
  depotId: number,
  options: RefitOptions,
): ResolvedDepot | null {
  const extra = options.fleetDepots;
  if (extra) {
    const found = extra.find((depot) => isUsableFleetDepot(depot) && depot.id === depotId);
    if (found) {
      const tile = { x: found.tile.x, y: found.tile.y };
      return {
        id: found.id,
        kind: found.kind,
        tile,
        orientation: found.orientation,
        entry: entryTile(tile, found.orientation),
        tiles: collectDepotTiles(found, tile),
        legacy: false,
      };
    }
  }
  const legacy = game.depots.find((depot) => depot.id === depotId);
  if (!legacy) return null;
  const tile = { x: legacy.tile.x, y: legacy.tile.y };
  return {
    id: legacy.id,
    kind: 'road_depot',
    tile,
    orientation: legacy.orientation,
    entry: entryTile(tile, legacy.orientation),
    tiles: [tile],
    legacy: true,
  };
}

function checkDepotFor(
  game: GameState,
  depotId: unknown,
  transport: TransportKind,
  options: RefitOptions,
): { ok: true; depot: ResolvedDepot } | { ok: false; error: string } {
  const needed = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isPositiveInt(depotId)) {
    return { ok: false, error: `Refitting a ${transport} needs a ${needed}.` };
  }
  const depot = resolveDepot(game, depotId, options);
  if (!depot) return { ok: false, error: `Unknown depot: ${depotId}.` };
  if (depot.kind !== needed) {
    return {
      ok: false,
      error: `Refitting a ${transport} needs a ${needed}; depot ${depotId} is a ${depot.kind}.`,
    };
  }
  return { ok: true, depot };
}

function isAtDepot(vehicle: VehicleState, depot: ResolvedDepot): boolean {
  if (!isUsableTile(vehicle.tile)) return false;
  if (tileEquals(vehicle.tile, depot.tile)) return true;
  if (tileEquals(vehicle.tile, depot.entry)) return true;
  return depot.tiles.some((tile) => tileEquals(vehicle.tile, tile));
}

// --- Refit job storage ---

// Live job list without attaching an empty one. Throws when the field is not a list.
function readRefits(state: GameState): RefitJob[] {
  const raw: unknown = (state as RefitHolder).refits;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('Refits must be a list.');
  return raw as RefitJob[];
}

// Job list for a mutating action, attached on first use.
function refitArray(state: GameState): RefitJob[] {
  const holder = state as RefitHolder;
  const raw: unknown = holder.refits;
  if (raw === undefined) {
    const jobs: RefitJob[] = [];
    holder.refits = jobs;
    return jobs;
  }
  if (!Array.isArray(raw)) throw new Error('Refits must be a list.');
  return raw as RefitJob[];
}

// Active refit jobs, oldest first. Returns an empty list when no refit is in progress.
export function getRefitJobs(state: GameState): RefitJob[] {
  return readRefits(state);
}

export function getRefitJobForVehicle(state: GameState, vehicleId: number): RefitJob | null {
  if (!isPositiveInt(vehicleId)) return null;
  return readRefits(state).find((job) => isRecord(job) && job.vehicleId === vehicleId) ?? null;
}

// --- Planning ---

function checkNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

function checkStateReady(state: GameState): string | null {
  if (!Array.isArray(state.ledger)) return 'Game state needs a ledger list to record a refit.';
  if (!isWholeNumber(state.day) || state.day < 0) {
    return 'Game day must be a non-negative integer to record a ledger entry.';
  }
  if (!isWholeNumber(state.tickInDay) || state.tickInDay < 0) {
    return 'Game tick must be a non-negative integer to schedule a refit.';
  }
  if (!isPositiveInt(state.nextId)) {
    return 'Game nextId must be a positive integer to record a ledger entry.';
  }
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    return 'Game cash must be a finite number to record a cash entry.';
  }
  return null;
}

// Whether a vehicle type is a valid refit target for this transport. Trains take wagons only;
// other transports take types of the same transport.
function isRefitCandidate(
  type: VehicleType,
  transport: TransportKind,
  currentTypeId: string,
  cargoClass: CargoClass,
): boolean {
  if (type.id === currentTypeId) return false;
  if (transport === 'train') {
    return (
      isTrainWagonType(type) &&
      type.cargoClasses.includes(cargoClass) &&
      getVehicleCapacity(type) > 0
    );
  }
  if (type.transport !== transport) return false;
  if (isTrainLocoType(type) || isTrainWagonType(type)) return false;
  return type.cargoClasses.includes(cargoClass) && getVehicleCapacity(type) > 0;
}

interface CargoOnUnit {
  typeId: string;
  amount: number;
  cargoClass: CargoClass;
}

function planRefit(
  game: GameState,
  request: RefitVehicleRequest,
  options: RefitOptions,
): RefitPlanResult {
  // Repair the legacy truck mirror first so checks and actions see the same fleet.
  syncFleetTruck(game);
  const raw: unknown = request;
  if (!isRecord(raw)) return fail('Refit request must be an object.');
  if (!isPositiveInt(raw.vehicleId)) return fail('Vehicle ID must be a positive integer.');
  const vehicle = game.vehicles.find((v) => isRecord(v) && v.id === raw.vehicleId);
  if (!vehicle) return fail(`Unknown vehicle: ${raw.vehicleId}.`);

  const noteError = checkNote(raw.note);
  if (noteError) return fail(noteError);

  const stateError = checkStateReady(game);
  if (stateError) return fail(stateError);

  let registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY;
  if (options.registry !== undefined) {
    if (isRegistryLike(options.registry)) registry = options.registry;
    else return fail('Refit registry is not valid.');
  }

  const transport = vehicle.transport;
  const depotCheck = checkDepotFor(game, raw.depotId, transport, options);
  if (!depotCheck.ok) return depotCheck;
  const depot = depotCheck.depot;

  // The legacy single truck is driven by the old truck simulation, which would overwrite a
  // refit on the next sync. Fleet trucks bought with FLT-002 refit normally.
  if (getLiveTruckView(game) !== null) {
    const mirror = findTruckMirror(game);
    if (mirror !== null && mirror.id === vehicle.id) {
      return fail('The legacy truck cannot be refitted; sell it and buy a fleet truck.');
    }
  }

  let jobs: RefitJob[];
  try {
    jobs = readRefits(game);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  if (jobs.some((job) => isRecord(job) && job.vehicleId === vehicle.id)) {
    return fail(`Vehicle ${vehicle.name} is already being refitted.`);
  }

  // Only a stationary vehicle parked at the depot can refit.
  const status = vehicle.status;
  if (status === 'driving' || vehicle.path.length > 0 || vehicle.progress > 0) {
    return fail(`Vehicle ${vehicle.name} is in transit and cannot be refitted.`);
  }
  if (status === 'servicing') {
    return fail(`Vehicle ${vehicle.name} is already being serviced or refitted.`);
  }
  if (status === 'dwelling' || status === 'queued') {
    return fail(`Vehicle ${vehicle.name} is busy at a stop and cannot be refitted.`);
  }
  if (!isRefitStartStatus(status)) {
    return fail(`Vehicle ${vehicle.name} cannot be refitted while ${status}.`);
  }
  if (!isAtDepot(vehicle, depot)) {
    return fail(`Vehicle ${vehicle.name} must be parked at depot ${depot.id} to refit.`);
  }

  // Cargo class and target type inputs.
  let cargoClass: CargoClass | undefined;
  if (raw.cargoClass !== undefined) {
    if (!isCargoClass(raw.cargoClass)) {
      return fail(`Unknown cargo class: ${String(raw.cargoClass)}.`);
    }
    cargoClass = raw.cargoClass;
  }
  let targetTypeId: string | undefined;
  if (raw.targetTypeId !== undefined) {
    if (!isNonEmptyString(raw.targetTypeId)) {
      return fail('Target vehicle type must be a non-empty string.');
    }
    targetTypeId = raw.targetTypeId;
  }

  // Which unit changes: unit 0 for trucks, planes and boats; one wagon for trains.
  const units = vehicle.units;
  if (!Array.isArray(units) || units.length === 0) {
    return fail('Vehicle has no units to refit.');
  }
  let unitIndex: number;
  let wagonIndex = -1;
  if (transport === 'train') {
    if (units.length < 2) return fail('A train refit needs at least one wagon.');
    if (raw.wagonIndex === undefined) return fail('Train refit needs a wagon index.');
    if (!isWholeNumber(raw.wagonIndex)) return fail('Wagon index must be a whole number.');
    wagonIndex = raw.wagonIndex;
    if (wagonIndex < 0 || wagonIndex > units.length - 2) {
      return fail(`Wagon index ${wagonIndex} is out of range.`);
    }
    unitIndex = wagonIndex + 1;
  } else {
    if (raw.wagonIndex !== undefined) return fail('Only a train refit takes a wagon index.');
    if (units.length !== 1) return fail(`A ${transport} refit needs exactly one unit.`);
    unitIndex = 0;
  }
  const unit = units[unitIndex];
  if (!isRecord(unit) || !isPositiveInt(unit.id) || !isNonEmptyString(unit.typeId)) {
    return fail('Vehicle unit is not valid.');
  }
  const currentType = registry.byId.get(unit.typeId);
  if (!currentType) return fail(`Unknown vehicle type: ${unit.typeId}.`);
  const label = transport === 'train' ? `Wagon ${wagonIndex}` : `Vehicle ${vehicle.name}`;
  if (transport === 'train') {
    if (!isTrainWagonType(currentType)) return fail(`Type ${currentType.id} is not a wagon.`);
  } else if (currentType.transport !== transport) {
    return fail(`Type ${currentType.id} is a ${currentType.transport}, not a ${transport}.`);
  }

  // Cargo on the changing unit must fit the new type.
  let cargoInfo: CargoOnUnit | null = null;
  const rawCargo: unknown = unit.cargo;
  if (rawCargo !== null && rawCargo !== undefined) {
    if (!isRecord(rawCargo) || !isNonEmptyString(rawCargo.typeId) || typeof rawCargo.amount !== 'number') {
      return fail(`${label} cargo is not valid.`);
    }
    const amount = rawCargo.amount;
    if (Number.isFinite(amount) && amount > 0) {
      const cargoDef = CARGO_BY_ID.get(rawCargo.typeId);
      if (!cargoDef) return fail(`${label} holds unknown cargo ${rawCargo.typeId}.`);
      cargoInfo = { typeId: rawCargo.typeId, amount, cargoClass: cargoDef.cargoClass };
    }
  }
  const cargoErrorFor = (target: VehicleType): string | null => {
    if (cargoInfo === null) return null;
    if (!canCarryCargoClass(target, cargoInfo.cargoClass)) {
      return `${label} holds ${cargoInfo.typeId}, which ${target.id} cannot carry. Unload it before the refit.`;
    }
    const targetCapacity = getVehicleCapacity(target);
    if (cargoInfo.amount > targetCapacity) {
      return `${label} load ${cargoInfo.amount} exceeds ${target.id} capacity ${targetCapacity}.`;
    }
    return null;
  };

  let targetType: VehicleType;
  if (targetTypeId !== undefined) {
    const target = registry.byId.get(targetTypeId);
    if (!target) return fail(`Unknown vehicle type: ${targetTypeId}.`);
    if (transport === 'train') {
      if (!isTrainWagonType(target)) return fail(`Type ${target.id} is not a wagon.`);
    } else if (target.transport !== transport) {
      return fail(`Type ${target.id} is a ${target.transport}, not a ${transport}.`);
    }
    if (target.id === currentType.id) {
      return fail(`${label} is already a ${target.name}.`);
    }
    if (cargoClass !== undefined && !canCarryCargoClass(target, cargoClass)) {
      return fail(`Type ${target.id} cannot carry ${cargoClass} cargo.`);
    }
    const cargoError = cargoErrorFor(target);
    if (cargoError) return fail(cargoError);
    targetType = target;
  } else {
    if (cargoClass === undefined) {
      return fail('Refit needs a target vehicle type or a cargo class.');
    }
    if (canCarryCargoClass(currentType, cargoClass)) {
      return fail(`${label} already carries ${cargoClass} cargo.`);
    }
    const candidates = registry.types.filter((type) =>
      isRefitCandidate(type, transport, currentType.id, cargoClass),
    );
    if (candidates.length === 0) {
      const noun = transport === 'train' ? 'wagon' : transport;
      return fail(`No ${noun} type can be refitted for ${cargoClass} cargo.`);
    }
    // Prefer a target that can hold the current cargo, then the lowest purchase price. Ties
    // keep the earlier registry entry.
    let pool = candidates;
    if (cargoInfo !== null) {
      const fitting = candidates.filter(
        (type) =>
          canCarryCargoClass(type, cargoInfo!.cargoClass) &&
          cargoInfo!.amount <= getVehicleCapacity(type),
      );
      if (fitting.length > 0) pool = fitting;
    }
    let best = pool[0];
    for (let i = 1; i < pool.length; i++) {
      if (pool[i].purchaseCost < best.purchaseCost) best = pool[i];
    }
    const cargoError = cargoErrorFor(best);
    if (cargoError) return fail(cargoError);
    targetType = best;
  }

  // Cost = handling fee + positive price difference. Time = fixed ticks for the transport.
  const fee = REFIT_RULES.fees[transport];
  const priceDifference = Math.max(0, targetType.purchaseCost - currentType.purchaseCost);
  const cost = Math.round(fee + priceDifference);
  const durationTicks = REFIT_RULES.ticks[transport];
  const readyTick = getGameTick(game) + durationTicks;
  if (game.money < cost) return fail('Not enough money for a refit.', { cost });

  return {
    ok: true,
    vehicle,
    depot,
    transport,
    changes: [{ unitId: unit.id, fromTypeId: currentType.id, toTypeId: targetType.id }],
    cost,
    durationTicks,
    readyTick,
    previousStatus: status,
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

function toQuote(plan: RefitPlan): RefitQuote {
  return {
    vehicleId: plan.vehicle.id,
    depotId: plan.depot.id,
    transport: plan.transport,
    changes: plan.changes.map((change) => ({ ...change })),
    cost: plan.cost,
    durationTicks: plan.durationTicks,
    readyTick: plan.readyTick,
  };
}

// --- Actions ---

// Check a refit request without changing cash, vehicles, jobs or the ledger. Returns the quote
// (cost, duration, finish tick and unit changes) when the refit is allowed.
export function checkRefitVehicle(
  game: GameState,
  request: RefitVehicleRequest,
  options: RefitOptions = {},
): RefitActionResult {
  const plan = planRefit(game, request, options);
  if (!plan.ok) return plan;
  const quote = toQuote(plan);
  return {
    ok: true,
    quote,
    cost: quote.cost,
    durationTicks: quote.durationTicks,
    readyTick: quote.readyTick,
  };
}

// Start a refit: take the cost from GameState.money, append an `upgrade` ledger entry with the
// vehicle ID as refId, add a RefitJob whose IDs come from GameState.nextId and park the vehicle
// at the depot in status `servicing`. advanceRefits(state) applies the unit changes when
// GameState reaches the job readyTick. Failed calls change nothing.
export function startRefit(
  game: GameState,
  request: RefitVehicleRequest,
  options: RefitOptions = {},
): RefitActionResult {
  const plan = planRefit(game, request, options);
  if (!plan.ok) return plan;

  let jobs: RefitJob[];
  try {
    jobs = refitArray(game);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const id = game.nextId++;
  const startedTick = getGameTick(game);
  const job: RefitJob = {
    id,
    vehicleId: plan.vehicle.id,
    depotId: plan.depot.id,
    transport: plan.transport,
    changes: plan.changes.map((change) => ({ ...change })),
    cost: plan.cost,
    previousStatus: plan.previousStatus,
    startedTick,
    readyTick: plan.readyTick,
    durationTicks: plan.durationTicks,
  };
  let entry: LedgerEntry;
  try {
    entry = recordUpgradeExpense(game, {
      amount: plan.cost,
      refId: plan.vehicle.id,
      note: plan.note,
    });
  } catch (error) {
    // The plan checked the entry fields, so this is unexpected. Restore the id counter.
    game.nextId = id;
    return fail(error instanceof Error ? error.message : String(error));
  }
  jobs.push(job);
  plan.vehicle.status = 'servicing';
  const quote = toQuote(plan);
  return {
    ok: true,
    quote,
    job,
    entry,
    cost: quote.cost,
    durationTicks: quote.durationTicks,
    readyTick: quote.readyTick,
  };
}

function applyRefitChanges(vehicle: VehicleState, changes: RefitChange[]): void {
  for (const change of changes) {
    const unit = vehicle.units.find((candidate) => isRecord(candidate) && candidate.id === change.unitId);
    if (!unit) continue;
    unit.typeId = change.toTypeId;
    // A lead unit change (truck, plane, boat) also updates the vehicle lead type ID.
    if (vehicle.units[0] === unit) vehicle.typeId = change.toTypeId;
  }
}

// Complete every refit job whose readyTick has been reached. Applies the unit type changes
// (updating capacity and cargo compatibility) and restores the vehicle status. Jobs for
// vehicles that no longer exist are dropped. Returns the completed jobs in job order.
export function advanceRefits(game: GameState): RefitJob[] {
  const raw: unknown = (game as RefitHolder).refits;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('Refits must be a list.');
  if (!isWholeNumber(game.day) || game.day < 0 || !isWholeNumber(game.tickInDay) || game.tickInDay < 0) {
    throw new Error('Game time must be valid to advance refits.');
  }
  const now = getGameTick(game);
  const jobs = raw as RefitJob[];
  const completed: RefitJob[] = [];
  const remaining: RefitJob[] = [];
  for (const job of jobs) {
    if (!isRecord(job) || !isWholeNumber(job.readyTick) || !Array.isArray(job.changes)) {
      throw new Error('Refit job is not valid.');
    }
    if (job.readyTick > now) {
      remaining.push(job);
      continue;
    }
    const vehicle = game.vehicles.find((candidate) => isRecord(candidate) && candidate.id === job.vehicleId);
    if (vehicle) {
      applyRefitChanges(vehicle, job.changes as RefitChange[]);
      vehicle.status = isRefitStartStatus(job.previousStatus) ? job.previousStatus : 'idle';
    }
    completed.push(job);
  }
  (game as RefitHolder).refits = remaining;
  return completed;
}

// --- Validation ---

// Check the optional `refits` field for a game state. Returns an empty list when valid,
// otherwise one message per problem. Also checks job ID uniqueness, that job IDs stay below
// GameState.nextId and that every job points at an existing vehicle with at most one job each.
export function validateRefits(state: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(state)) return ['Game state must be an object.'];
  const raw = state.refits;
  if (raw === undefined) return errors;
  if (!Array.isArray(raw)) return ['Refits must be a list.'];

  const ids = new Set<number>();
  const vehicleIds = new Set<number>();
  const nextId = state.nextId;
  const vehicles = Array.isArray(state.vehicles) ? state.vehicles : null;

  raw.forEach((job: unknown, index: number) => {
    const label = `Refit ${index}`;
    if (!isRecord(job)) {
      errors.push(`${label} must be an object.`);
      return;
    }
    const id = job.id;
    const vehicleId = job.vehicleId;
    const depotId = job.depotId;
    const transport = job.transport;
    const cost = job.cost;
    const previousStatus = job.previousStatus;
    const startedTick = job.startedTick;
    const readyTick = job.readyTick;
    const durationTicks = job.durationTicks;

    if (!isPositiveInt(id)) {
      errors.push(`${label} needs a positive integer id.`);
    } else if (ids.has(id)) {
      errors.push(`${label} repeats id ${id}.`);
    } else {
      ids.add(id);
      if (isPositiveInt(nextId) && id >= nextId) {
        errors.push(`${label} id must be lower than nextId ${nextId}.`);
      }
    }
    if (!isPositiveInt(vehicleId)) {
      errors.push(`${label} vehicleId must be a positive integer.`);
    } else if (vehicleIds.has(vehicleId)) {
      errors.push(`Vehicle ${vehicleId} has more than one refit job.`);
    } else {
      vehicleIds.add(vehicleId);
      if (!vehicles || !vehicles.some((vehicle) => isRecord(vehicle) && vehicle.id === vehicleId)) {
        errors.push(`${label} vehicle ${vehicleId} does not exist.`);
      }
    }
    if (!isPositiveInt(depotId)) errors.push(`${label} depotId must be a positive integer.`);
    if (!isTransportKind(transport)) errors.push(`${label} transport is not valid.`);
    if (!isWholeNumber(cost) || cost < 0) {
      errors.push(`${label} cost must be a non-negative whole number of dollars.`);
    }
    if (!isRefitStartStatus(previousStatus)) {
      errors.push(`${label} previousStatus must be idle, paused or waitingForRoute.`);
    }
    if (!isWholeNumber(startedTick) || startedTick < 0) {
      errors.push(`${label} startedTick must be a non-negative whole number.`);
    }
    if (!isPositiveInt(durationTicks)) {
      errors.push(`${label} durationTicks must be a positive whole number.`);
    }
    if (!isWholeNumber(readyTick) || readyTick < 0) {
      errors.push(`${label} readyTick must be a non-negative whole number.`);
    } else if (isWholeNumber(startedTick) && startedTick >= 0 && isPositiveInt(durationTicks)) {
      if (readyTick !== startedTick + durationTicks) {
        errors.push(`${label} readyTick must equal startedTick plus durationTicks.`);
      }
    }

    const changes = job.changes;
    if (!Array.isArray(changes) || changes.length === 0) {
      errors.push(`${label} needs at least one unit change.`);
    } else {
      changes.forEach((change: unknown, changeIndex: number) => {
        const changeLabel = `${label} change ${changeIndex}`;
        if (!isRecord(change)) {
          errors.push(`${changeLabel} must be an object.`);
          return;
        }
        if (!isPositiveInt(change.unitId)) {
          errors.push(`${changeLabel} unitId must be a positive integer.`);
        }
        if (!isNonEmptyString(change.fromTypeId)) {
          errors.push(`${changeLabel} fromTypeId must be a non-empty string.`);
        }
        if (!isNonEmptyString(change.toTypeId)) {
          errors.push(`${changeLabel} toTypeId must be a non-empty string.`);
        }
        if (
          isNonEmptyString(change.fromTypeId) &&
          isNonEmptyString(change.toTypeId) &&
          change.fromTypeId === change.toTypeId
        ) {
          errors.push(`${changeLabel} must change the unit type.`);
        }
      });
    }
  });
  return errors;
}
