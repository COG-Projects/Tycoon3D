import { SETTINGS } from '../../data/settings';
import { ageLot } from '../cargo/lots';
import { calculatePayment, tripTotals, type PaymentResult, type PaymentVehicle, type TripLeg } from '../cargo/payments';
import { canTakeHubLot, hubForStop, hubStoreTotals, type RouteHub } from '../routes/hubs';
import {
  ORDER_RULE_INFO,
  orderRuleErrors,
  readSavedOrderRule,
  type SavedOrderRule,
} from './orders';
import type { CargoLot, StopId } from './types';

// FLT-021 transfer orders and multimodal hubs. Plain TypeScript, no Three.js. Pure helpers:
// inputs are never changed and every result is plain JSON data.
//
// Cargo batches are CargoLot entries. Public supply has ownerCompanyId null at a stop. Company
// hub store cargo has ownerCompanyId set at a hub member stop (see routes/hubs.ts). Vehicle
// cargo lots have stopId null and ownerCompanyId set to the owning company. Trip history is
// kept per lot id in TransferWorld.trips: completed legs plus hub storage ticks.
//
// Rules:
// - transfer: unload matching cargo into the shared hub store at the visited hub stop. No
//   payment. Each lot keeps its amount, ageTicks and sourceId.
// - load / full: take hub store cargo owned by the company first, then public local supply at
//   the visited stop. Rival company lots can never be taken.
// - final sell (any unloading rule that is not transfer): pay once per delivered lot with
//   calculatePayment using total distance and trip time across all legs plus hub storage.
// - Hub cargo ages and spoils with ageHubStoreCargo; spoiled lots are removed.

export interface TripState {
  // Completed travel legs for this cargo batch, in order.
  legs: TripLeg[];
  // Whole ticks this batch waited in a hub store.
  storageTicks: number;
}

export interface TransferWorld {
  companyId: number;
  // Public supply lots (owner null) and hub store lots (owner set, stopId at a member stop).
  lots: CargoLot[];
  // Trip history by lot id. Missing entry means no legs and no storage yet.
  trips: Record<number, TripState>;
  nextLotId: number;
}

export interface TransferCargoHold {
  // Whole cargo units this hold can take. 0 holds nothing.
  capacity: number;
  // Cargo ids this hold can carry. null or undefined means any cargo.
  accepts?: readonly string[] | null;
}

export interface TransferVehicle {
  // In-transit lots of the company (stopId null, ownerCompanyId set).
  lots: CargoLot[];
  // Total cargo capacity in units. null or undefined means unlimited.
  capacity?: number | null;
  // Cargo ids the vehicle accepts. null or undefined means any cargo.
  accepts?: readonly string[] | null;
  // Per-unit cargo holds. When given, loading fills these holds: each hold carries one cargo
  // type at a time, up to its own capacity, and only cargo ids the hold accepts.
  holds?: readonly TransferCargoHold[] | null;
}

export interface CargoAmount {
  cargoId: string;
  amount: number;
}

export interface LoadingDwellOptions {
  // Extra dwell ticks per cargo unit that moves at the stop. Fractions round up.
  ticksPerCargoUnit?: number;
  // Vehicle length and stop platform length in units. Units past the platform add dwell.
  vehicleLength?: number;
  platformLength?: number;
  ticksPerExtraLength?: number;
}

export interface HubStopOptions {
  // RouteOrder or order rule fields: load, waitTicks, cargoId.
  order: unknown;
  stopId: StopId;
  hubs: readonly RouteHub[];
  // Travel leg that ends at this stop. Added to the trip history of all carrying lots.
  leg?: TripLeg;
  // Cargo ids this stop accepts from the vehicle for a final sale. null or undefined means all.
  acceptFromVehicle?: readonly string[] | null;
  // Most whole units accepted per cargo id for a final sale. Cargo ids without an entry are
  // accepted in any amount. Units over a limit stay on the vehicle and earn nothing.
  acceptUnits?: Readonly<Record<string, number>> | null;
  // Vehicle data needed to price a final sale. Required when cargo is sold here.
  paymentVehicle?: PaymentVehicle | null;
  // Extra public supply at this stop (for example industry stock made while waiting).
  localSupply?: readonly CargoLot[];
  // Extra cargo units that can still arrive while a full-load order waits.
  refill?: Readonly<Record<string, number>>;
  // Optional loading-time scaling. Omit it to keep the base station dwell.
  loading?: LoadingDwellOptions;
}

export interface HubStopResult {
  ok: boolean;
  errors: string[];
  world: TransferWorld;
  vehicle: TransferVehicle;
  transferred: CargoAmount[];
  loaded: CargoAmount[];
  sold: CargoAmount[];
  // Final sale payment in whole dollars. 0 on transfer, load or empty visits.
  payment: number;
  payments: PaymentResult[];
  // Lot ids of the sold lots in the same order as payments.
  paymentLotIds: number[];
  waitingForFullLoad: boolean;
  dwellTicks: number;
  skipped: boolean;
  // Resulting company store totals for the hub at this stop (empty object when not in a hub).
  hubStore: Record<string, number>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function cloneLot(lot: CargoLot): CargoLot {
  return {
    id: lot.id,
    cargoId: lot.cargoId,
    amount: lot.amount,
    ageTicks: lot.ageTicks,
    sourceId: lot.sourceId,
    stopId: lot.stopId,
    ownerCompanyId: lot.ownerCompanyId,
  };
}

function cloneTrip(trip: TripState | undefined): TripState {
  if (!trip) return { legs: [], storageTicks: 0 };
  return {
    legs: trip.legs.map((leg) => ({ distanceTiles: leg.distanceTiles, tripTicks: leg.tripTicks })),
    storageTicks: trip.storageTicks,
  };
}

function cloneTrips(trips: Record<number, TripState>): Record<number, TripState> {
  const out: Record<number, TripState> = {};
  for (const [key, trip] of Object.entries(trips)) out[Number(key)] = cloneTrip(trip);
  return out;
}

function cloneWorld(world: TransferWorld): TransferWorld {
  return {
    companyId: world.companyId,
    lots: world.lots.map(cloneLot),
    trips: cloneTrips(world.trips),
    nextLotId: world.nextLotId,
  };
}

function cloneVehicle(vehicle: TransferVehicle): TransferVehicle {
  const holds = Array.isArray(vehicle.holds)
    ? vehicle.holds.map((hold) => ({
        capacity: hold.capacity,
        accepts:
          hold.accepts === undefined || hold.accepts === null ? hold.accepts : [...hold.accepts],
      }))
    : vehicle.holds;
  return {
    lots: vehicle.lots.map(cloneLot),
    capacity: vehicle.capacity,
    accepts: vehicle.accepts === undefined || vehicle.accepts === null ? vehicle.accepts : [...vehicle.accepts],
    holds,
  };
}

function addAmount(list: CargoAmount[], cargoId: string, amount: number): void {
  if (amount <= 0) return;
  const existing = list.find((entry) => entry.cargoId === cargoId);
  if (existing) existing.amount += amount;
  else list.push({ cargoId, amount });
}

function vehicleTotal(vehicle: TransferVehicle): number {
  return vehicle.lots.reduce((sum, lot) => sum + lot.amount, 0);
}

// Total capacity in units from per-unit holds, or the pooled capacity field when no holds are set.
function effectiveCapacity(vehicle: TransferVehicle): number | null {
  if (Array.isArray(vehicle.holds)) {
    let total = 0;
    for (const hold of vehicle.holds) total += hold.capacity;
    return total;
  }
  return vehicle.capacity === undefined || vehicle.capacity === null ? null : vehicle.capacity;
}

function validateLeg(leg: unknown): TripLeg | null {
  if (!isRecord(leg)) return null;
  const distanceTiles = leg.distanceTiles;
  const tripTicks = leg.tripTicks;
  if (typeof distanceTiles !== 'number' || !Number.isFinite(distanceTiles) || distanceTiles < 0) return null;
  if (!isNonNegativeInt(tripTicks)) return null;
  return { distanceTiles, tripTicks };
}

function validateInputs(world: unknown, vehicle: unknown, hubs: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(world)) {
    errors.push('Transfer world must be an object.');
    return errors;
  }
  if (!isPositiveInt(world.companyId)) errors.push('Transfer world companyId must be a positive integer.');
  if (!Array.isArray(world.lots)) errors.push('Transfer world lots must be a list.');
  if (!isRecord(world.trips)) errors.push('Transfer world trips must be an object.');
  if (!isPositiveInt(world.nextLotId)) errors.push('Transfer world nextLotId must be a positive integer.');
  if (!isRecord(vehicle)) {
    errors.push('Transfer vehicle must be an object.');
  } else {
    if (!Array.isArray(vehicle.lots)) errors.push('Transfer vehicle lots must be a list.');
    if (
      vehicle.capacity !== undefined &&
      vehicle.capacity !== null &&
      !isNonNegativeInt(vehicle.capacity)
    ) {
      errors.push('Transfer vehicle capacity must be a non-negative integer or null.');
    }
    if (vehicle.holds !== undefined && vehicle.holds !== null) {
      if (!Array.isArray(vehicle.holds)) {
        errors.push('Transfer vehicle holds must be a list or null.');
      } else {
        for (const hold of vehicle.holds) {
          if (!isRecord(hold)) {
            errors.push('Each transfer vehicle hold must be an object.');
            break;
          }
          if (!isNonNegativeInt(hold.capacity)) {
            errors.push('Transfer vehicle hold capacity must be a non-negative whole number.');
            break;
          }
          if (
            hold.accepts !== undefined &&
            hold.accepts !== null &&
            (!Array.isArray(hold.accepts) ||
              hold.accepts.some((id) => typeof id !== 'string' || id.length === 0))
          ) {
            errors.push('Transfer vehicle hold accepts must be a list of cargo ids or null.');
            break;
          }
        }
      }
    }
  }
  if (!Array.isArray(hubs)) errors.push('Hubs must be a list.');
  return errors;
}

function safeWorldClone(world: unknown): TransferWorld {
  if (
    isRecord(world) &&
    isPositiveInt(world.companyId) &&
    Array.isArray(world.lots) &&
    isRecord(world.trips) &&
    isPositiveInt(world.nextLotId)
  ) {
    return cloneWorld(world as unknown as TransferWorld);
  }
  return { companyId: 1, lots: [], trips: {}, nextLotId: 1 };
}

function safeVehicleClone(vehicle: unknown): TransferVehicle {
  if (isRecord(vehicle) && Array.isArray(vehicle.lots)) {
    return cloneVehicle(vehicle as unknown as TransferVehicle);
  }
  return { lots: [] };
}

function fail(errors: string[], world: unknown, vehicle: unknown): HubStopResult {
  return {
    ok: false,
    errors,
    world: safeWorldClone(world),
    vehicle: safeVehicleClone(vehicle),
    transferred: [],
    loaded: [],
    sold: [],
    payment: 0,
    payments: [],
    paymentLotIds: [],
    waitingForFullLoad: false,
    dwellTicks: 0,
    skipped: false,
    hubStore: {},
  };
}

/** Create an empty transfer world for a company with a lot list and optional trip map. */
export function createTransferWorld(
  companyId: number,
  lots: readonly CargoLot[] = [],
  trips: Record<number, TripState> = {},
  nextLotId?: number,
): TransferWorld {
  if (!isPositiveInt(companyId)) throw new Error('companyId must be a positive integer.');
  if (!Array.isArray(lots)) throw new Error('lots must be a list.');
  if (!isRecord(trips)) throw new Error('trips must be an object.');
  let maxId = 0;
  for (const lot of lots) if (lot.id > maxId) maxId = lot.id;
  for (const key of Object.keys(trips)) {
    const id = Number(key);
    if (id > maxId) maxId = id;
  }
  const next = nextLotId === undefined ? maxId + 1 : nextLotId;
  if (!isPositiveInt(next)) throw new Error('nextLotId must be a positive integer.');
  return {
    companyId,
    lots: lots.map(cloneLot),
    trips: cloneTrips(trips),
    nextLotId: next,
  };
}

/** Append one completed travel leg to every lot the vehicle carries. */
export function addTravelLeg(
  world: TransferWorld,
  vehicle: TransferVehicle,
  leg: TripLeg,
): { world: TransferWorld; vehicle: TransferVehicle } {
  const validLeg = validateLeg(leg);
  if (!validLeg) throw new Error('Travel leg needs a non-negative distance and whole ticks.');
  const nextWorld = cloneWorld(world);
  const nextVehicle = cloneVehicle(vehicle);
  for (const lot of nextVehicle.lots) {
    const trip = nextWorld.trips[lot.id] ?? { legs: [], storageTicks: 0 };
    trip.legs.push({ ...validLeg });
    nextWorld.trips[lot.id] = trip;
  }
  return { world: nextWorld, vehicle: nextVehicle };
}

/** Trip totals for one lot: all legs plus hub storage ticks. */
export function lotTripTotals(world: TransferWorld, lotId: number) {
  return tripTotals(world.trips[lotId]?.legs ?? [], world.trips[lotId]?.storageTicks ?? 0);
}

function loadingOptionErrors(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ['loading must be an object.'];
  const errors: string[] = [];
  const rate = value.ticksPerCargoUnit;
  if (rate !== undefined && (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0)) {
    errors.push('loading.ticksPerCargoUnit must be a non-negative number.');
  }
  if (value.vehicleLength !== undefined && !isPositiveInt(value.vehicleLength)) {
    errors.push('loading.vehicleLength must be a positive whole number.');
  }
  if (value.platformLength !== undefined && !isPositiveInt(value.platformLength)) {
    errors.push('loading.platformLength must be a positive whole number.');
  }
  const overflowRate = value.ticksPerExtraLength;
  if (
    overflowRate !== undefined &&
    (typeof overflowRate !== 'number' || !Number.isFinite(overflowRate) || overflowRate < 0)
  ) {
    errors.push('loading.ticksPerExtraLength must be a non-negative number.');
  }
  return errors;
}

function totalCargoAmount(list: readonly CargoAmount[]): number {
  return list.reduce((sum, entry) => sum + entry.amount, 0);
}

function loadingDwellTicks(
  base: number,
  movedUnits: number,
  loading: LoadingDwellOptions | undefined,
): number {
  if (!loading || base <= 0 || movedUnits <= 0) return base;
  let extra = 0;
  const cargoRate = loading.ticksPerCargoUnit;
  if (typeof cargoRate === 'number' && Number.isFinite(cargoRate) && cargoRate > 0) {
    extra += Math.ceil(movedUnits * cargoRate);
  }
  const length = loading.vehicleLength;
  const platform = loading.platformLength;
  const overflowRate = loading.ticksPerExtraLength;
  if (
    isPositiveInt(length) &&
    isPositiveInt(platform) &&
    length > platform &&
    typeof overflowRate === 'number' &&
    Number.isFinite(overflowRate) &&
    overflowRate > 0
  ) {
    extra += Math.ceil((length - platform) * overflowRate);
  }
  return base + extra;
}

function allowedCargo(
  cargoId: string,
  rule: SavedOrderRule,
  vehicle: TransferVehicle,
  lockedCargo: string | null,
): boolean {
  if (rule.cargoId !== null && cargoId !== rule.cargoId) return false;
  if (lockedCargo !== null && cargoId !== lockedCargo) return false;
  if (Array.isArray(vehicle.accepts) && !vehicle.accepts.includes(cargoId)) return false;
  return true;
}

function lotVisibleSupply(lot: CargoLot): boolean {
  return lot.ownerCompanyId === null;
}

// --- Cargo room helpers ---

interface VehicleCargoSpace {
  // Whole units of one cargo that can still be loaded now.
  room(cargoId: string): number;
  // Free units across every hold.
  totalFree(): number;
  // Use up to amount units of room for one cargo and return the units taken.
  take(cargoId: string, amount: number): number;
}

interface HoldSpace {
  capacity: number;
  accepts: readonly string[] | null;
  cargoId: string | null;
  used: number;
}

function holdAcceptsCargo(accepts: readonly string[] | null, cargoId: string): boolean {
  return accepts === null || accepts.includes(cargoId);
}

// Cargo room for one vehicle. With per-unit holds, each hold carries one cargo type at a time
// up to its own capacity and only cargo ids it accepts. Without holds the vehicle has one
// pooled cargo space limited by its capacity and accepts list.
function createVehicleCargoSpace(vehicle: TransferVehicle): VehicleCargoSpace {
  if (!Array.isArray(vehicle.holds)) {
    const accepts =
      vehicle.accepts === undefined || vehicle.accepts === null ? null : [...vehicle.accepts];
    const capacity =
      vehicle.capacity === undefined || vehicle.capacity === null
        ? Infinity
        : Math.max(0, vehicle.capacity);
    let free = Math.max(0, capacity - vehicleTotal(vehicle));
    return {
      room(cargoId: string): number {
        return holdAcceptsCargo(accepts, cargoId) ? free : 0;
      },
      totalFree(): number {
        return free;
      },
      take(cargoId: string, amount: number): number {
        if (!holdAcceptsCargo(accepts, cargoId)) return 0;
        const taken = Math.max(0, Math.min(Math.floor(amount), free));
        free -= taken;
        return taken;
      },
    };
  }
  const holds: HoldSpace[] = vehicle.holds.map((hold) => ({
    capacity: hold.capacity,
    accepts: hold.accepts === undefined || hold.accepts === null ? null : [...hold.accepts],
    cargoId: null,
    used: 0,
  }));
  // Seat cargo already on the vehicle: same-cargo holds first, then empty holds that accept it.
  for (const lot of vehicle.lots) {
    let left = lot.amount;
    for (let i = 0; i < holds.length && left > 0; i++) {
      const hold = holds[i];
      if (hold.cargoId !== lot.cargoId) continue;
      const take = Math.min(left, hold.capacity - hold.used);
      if (take > 0) {
        hold.used += take;
        left -= take;
      }
    }
    for (let i = 0; i < holds.length && left > 0; i++) {
      const hold = holds[i];
      if (hold.cargoId !== null || !holdAcceptsCargo(hold.accepts, lot.cargoId)) continue;
      const take = Math.min(left, hold.capacity);
      if (take > 0) {
        hold.cargoId = lot.cargoId;
        hold.used = take;
        left -= take;
      }
    }
  }
  const freeIn = (hold: HoldSpace): number => Math.max(0, hold.capacity - hold.used);
  return {
    room(cargoId: string): number {
      let total = 0;
      for (const hold of holds) {
        if (!holdAcceptsCargo(hold.accepts, cargoId)) continue;
        if (hold.cargoId !== null && hold.cargoId !== cargoId) continue;
        total += freeIn(hold);
      }
      return total;
    },
    totalFree(): number {
      let total = 0;
      for (const hold of holds) total += freeIn(hold);
      return total;
    },
    take(cargoId: string, amount: number): number {
      let left = Math.max(0, Math.floor(amount));
      let taken = 0;
      for (let pass = 0; pass < 2 && left > 0; pass++) {
        for (const hold of holds) {
          if (left <= 0) break;
          if (!holdAcceptsCargo(hold.accepts, cargoId)) continue;
          // Pass 0 tops up holds already carrying this cargo; pass 1 opens empty holds.
          if (pass === 0 ? hold.cargoId !== cargoId : hold.cargoId !== null) continue;
          const take = Math.min(left, freeIn(hold));
          if (take <= 0) continue;
          if (hold.cargoId === null) hold.cargoId = cargoId;
          hold.used += take;
          left -= take;
          taken += take;
        }
      }
      return taken;
    },
  };
}

// --- Serve one stop visit ---

/**
 * Serve one stop visit for a hub-aware order. Handles transfer, load, full, noLoad, wait and
 * skip rules. Pure: the inputs are not changed; the new world and vehicle are returned.
 */
export function serveHubStop(
  world: TransferWorld,
  vehicle: TransferVehicle,
  options: HubStopOptions,
): HubStopResult {
  if (!isRecord(options)) {
    return fail(['Stop options must be an object.'], world, vehicle);
  }
  const inputErrors = validateInputs(world, vehicle, options.hubs);
  if (inputErrors.length > 0) return fail(inputErrors, world, vehicle);
  const orderErrors = orderRuleErrors(options.order);
  if (!isPositiveInt(options.stopId)) orderErrors.push('Stop id must be a positive integer.');
  if (orderErrors.length > 0) return fail(orderErrors, world, vehicle);
  const parsed = readSavedOrderRule(options.order);
  if (!parsed.ok) return fail(parsed.errors, world, vehicle);
  const rule = parsed.rule;

  let leg: TripLeg | undefined;
  if (options.leg !== undefined) {
    const valid = validateLeg(options.leg);
    if (!valid) return fail(['Travel leg needs a non-negative distance and whole ticks.'], world, vehicle);
    leg = valid;
  }
  if (options.acceptFromVehicle !== undefined && options.acceptFromVehicle !== null) {
    if (
      !Array.isArray(options.acceptFromVehicle) ||
      options.acceptFromVehicle.some((id) => typeof id !== 'string' || id.length === 0)
    ) {
      return fail(['acceptFromVehicle must be a list of cargo ids or null.'], world, vehicle);
    }
  }
  if (options.acceptUnits !== undefined && options.acceptUnits !== null) {
    if (!isRecord(options.acceptUnits)) {
      return fail(['acceptUnits must be an object or null.'], world, vehicle);
    }
    for (const [cargoId, units] of Object.entries(options.acceptUnits)) {
      if (cargoId.length === 0 || !isNonNegativeInt(units)) {
        return fail(['acceptUnits must map cargo ids to non-negative whole units.'], world, vehicle);
      }
    }
  }
  if (options.localSupply !== undefined && !Array.isArray(options.localSupply)) {
    return fail(['localSupply must be a list.'], world, vehicle);
  }
  if (options.refill !== undefined) {
    if (!isRecord(options.refill)) return fail(['refill must be an object.'], world, vehicle);
    for (const [cargoId, units] of Object.entries(options.refill)) {
      if (cargoId.length === 0 || !isNonNegativeInt(units)) {
        return fail(['refill must map cargo ids to non-negative whole units.'], world, vehicle);
      }
    }
  }
  const loadingErrors = loadingOptionErrors(options.loading);
  if (loadingErrors.length > 0) return fail(loadingErrors, world, vehicle);

  let nextWorld = cloneWorld(world);
  let nextVehicle = cloneVehicle(vehicle);
  if (leg) {
    const moved = addTravelLeg(nextWorld, nextVehicle, leg);
    nextWorld = moved.world;
    nextVehicle = moved.vehicle;
  }

  const hub = hubForStop(options.stopId, options.hubs);
  const hubStopIds = hub ? hub.stopIds : [];
  const transferred: CargoAmount[] = [];
  const loaded: CargoAmount[] = [];
  const sold: CargoAmount[] = [];
  const payments: PaymentResult[] = [];
  const paymentLotIds: number[] = [];
  let payment = 0;
  let waitingForFullLoad = false;
  let skipped = false;
  let dwellTicks: number = SETTINGS.stationDwellTicks;

  const result = (): HubStopResult => ({
    ok: true,
    errors: [],
    world: nextWorld,
    vehicle: nextVehicle,
    transferred,
    loaded,
    sold,
    payment,
    payments,
    paymentLotIds,
    waitingForFullLoad,
    dwellTicks,
    skipped,
    hubStore: hub ? hubStoreTotals(nextWorld.lots, hubStopIds, nextWorld.companyId) : {},
  });

  // skipAlways: pass every stop without service, dwell, unloading or loading.
  if (rule.load === 'skipAlways') {
    skipped = true;
    dwellTicks = 0;
    return result();
  }

  // transfer: unload matching cargo into the shared hub store, no payment.
  if (rule.load === 'transfer') {
    if (!hub) return fail(['Transfer order needs a stop in a hub.'], world, vehicle);
    const keep: CargoLot[] = [];
    for (const lot of nextVehicle.lots) {
      const matches = rule.cargoId === null || lot.cargoId === rule.cargoId;
      if (!matches) {
        keep.push(lot);
        continue;
      }
      // Move the lot into the hub store at the visited member stop. Amount, age and source stay.
      const stored: CargoLot = {
        ...cloneLot(lot),
        stopId: options.stopId,
        ownerCompanyId: nextWorld.companyId,
      };
      nextWorld.lots.push(stored);
      if (!nextWorld.trips[stored.id]) nextWorld.trips[stored.id] = { legs: [], storageTicks: 0 };
      addAmount(transferred, stored.cargoId, stored.amount);
    }
    nextVehicle.lots = keep;
    dwellTicks = loadingDwellTicks(
      SETTINGS.stationDwellTicks,
      totalCargoAmount(transferred),
      options.loading,
    );
    return result();
  }

  // skip: pass an empty vehicle or a full vehicle without stopping.
  if (rule.load === 'skip') {
    const capacity = effectiveCapacity(nextVehicle);
    if (nextVehicle.lots.length === 0 || (capacity !== null && vehicleTotal(nextVehicle) >= capacity)) {
      skipped = true;
      dwellTicks = 0;
      return result();
    }
  }

  // Unload accepted cargo and pay once for the final sale. Load and full orders only load;
  // they do not sell carried cargo at the stop. Explicit unload rules sell accepted cargo.
  const info = ORDER_RULE_INFO[rule.load];
  // FLT-061: load and full orders never sell carried cargo, even though their rule info
  // lists unloadsCargo for the legacy mixed load/unload flow.
  const sellsCargo = info.unloadsCargo && rule.load !== 'load' && rule.load !== 'full';
  if (sellsCargo) {
    const accept = options.acceptFromVehicle;
    const accepted = (cargoId: string): boolean =>
      accept === undefined || accept === null || accept.includes(cargoId);
    const limits = options.acceptUnits ?? null;
    const remainingUnits: Record<string, number> = {};
    if (limits !== null) {
      for (const [cargoId, units] of Object.entries(limits)) remainingUnits[cargoId] = units;
    }
    const remaining: CargoLot[] = [];
    const toSell: Array<{ lot: CargoLot; amount: number }> = [];
    for (const lot of nextVehicle.lots) {
      if (!accepted(lot.cargoId)) {
        remaining.push(lot);
        continue;
      }
      const limited = limits !== null && Object.prototype.hasOwnProperty.call(remainingUnits, lot.cargoId);
      const limit = limited ? remainingUnits[lot.cargoId] : Infinity;
      const amount = Math.min(lot.amount, limit);
      if (!(amount > 0)) {
        remaining.push(lot);
        continue;
      }
      if (limited) remainingUnits[lot.cargoId] = limit - amount;
      toSell.push({ lot, amount });
      // Only the accepted units sell; any extra units stay on the vehicle.
      if (amount < lot.amount) remaining.push({ ...cloneLot(lot), amount: lot.amount - amount });
    }
    if (toSell.length > 0) {
      if (!options.paymentVehicle) {
        return fail(['Selling cargo at a stop needs a payment vehicle.'], world, vehicle);
      }
      try {
        for (const entry of toSell) {
          const lot = entry.lot;
          const totals = lotTripTotals(nextWorld, lot.id);
          const paid = calculatePayment({
            cargoId: lot.cargoId,
            amount: entry.amount,
            distanceTiles: totals.distanceTiles,
            tripTicks: totals.tripTicks,
            vehicle: options.paymentVehicle,
            ageTicks: lot.ageTicks,
          });
          payments.push(paid);
          paymentLotIds.push(lot.id);
          payment += paid.payment;
          addAmount(sold, lot.cargoId, entry.amount);
          if (entry.amount >= lot.amount) delete nextWorld.trips[lot.id];
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Payment failed.';
        return fail([message], world, vehicle);
      }
      nextVehicle.lots = remaining;
    }
  }

  // Load hub store cargo first, then local public supply at this stop.
  if (info.loadsCargo) {
    const capacity = effectiveCapacity(nextVehicle);
    const space = createVehicleCargoSpace(nextVehicle);
    let lockedCargo: string | null = null;
    if (nextVehicle.lots.length > 0) {
      const types = new Set(nextVehicle.lots.map((lot) => lot.cargoId));
      if (types.size === 1) lockedCargo = [...types][0];
    }

    const takeHub = (cargoId: string): void => {
      if (space.room(cargoId) <= 0) return;
      let remaining: CargoLot[] = [];
      for (const lot of nextWorld.lots) {
        const lotRoom = space.room(cargoId);
        if (
          lotRoom > 0 &&
          lot.cargoId === cargoId &&
          canTakeHubLot(lot, hubStopIds, nextWorld.companyId)
        ) {
          const take = space.take(cargoId, Math.min(lot.amount, lotRoom));
          if (take <= 0) {
            remaining.push(lot);
            continue;
          }
          if (take === lot.amount) {
            const movedLot: CargoLot = { ...cloneLot(lot), stopId: null, ownerCompanyId: nextWorld.companyId };
            nextVehicle.lots.push(movedLot);
            if (!nextWorld.trips[movedLot.id]) nextWorld.trips[movedLot.id] = { legs: [], storageTicks: 0 };
            addAmount(loaded, cargoId, take);
            continue;
          }
          const newId = nextWorld.nextLotId++;
          const movedLot: CargoLot = {
            ...cloneLot(lot),
            id: newId,
            amount: take,
            stopId: null,
            ownerCompanyId: nextWorld.companyId,
          };
          nextWorld.trips[newId] = cloneTrip(nextWorld.trips[lot.id]);
          lot.amount -= take;
          remaining.push(lot);
          nextVehicle.lots.push(movedLot);
          addAmount(loaded, cargoId, take);
          continue;
        }
        remaining.push(lot);
      }
      nextWorld.lots = remaining;
    };

    // Hub cargo first: pick the largest compatible hub cargo type, repeat while room remains.
    while (space.totalFree() > 0) {
      const totals: Record<string, number> = {};
      for (const lot of nextWorld.lots) {
        if (!canTakeHubLot(lot, hubStopIds, nextWorld.companyId)) continue;
        if (!allowedCargo(lot.cargoId, rule, nextVehicle, lockedCargo)) continue;
        if (space.room(lot.cargoId) <= 0) continue;
        totals[lot.cargoId] = (totals[lot.cargoId] ?? 0) + lot.amount;
      }
      let chosen: string | null = null;
      let best = 0;
      for (const [cargoId, units] of Object.entries(totals)) {
        if (units > best || (units === best && chosen !== null && cargoId < chosen)) {
          chosen = cargoId;
          best = units;
        }
      }
      if (chosen === null) break;
      if (lockedCargo === null) lockedCargo = chosen;
      takeHub(chosen);
    }

    // Local public supply at the visited stop fills the remaining room.
    if (space.totalFree() > 0) {
      const extraLocal: CargoLot[] = (options.localSupply ?? []).map(cloneLot);
      const localCandidates = (): CargoLot[] => [
        ...nextWorld.lots.filter((lot) => lotVisibleSupply(lot) && lot.stopId === options.stopId).map(cloneLot),
        ...extraLocal,
      ];
      if (lockedCargo === null) {
        const totals: Record<string, number> = {};
        for (const lot of localCandidates()) {
          if (!allowedCargo(lot.cargoId, rule, nextVehicle, null)) continue;
          if (space.room(lot.cargoId) <= 0) continue;
          totals[lot.cargoId] = (totals[lot.cargoId] ?? 0) + lot.amount;
        }
        let best = 0;
        for (const [cargoId, units] of Object.entries(totals)) {
          if (units > best || (units === best && lockedCargo !== null && cargoId < lockedCargo)) {
            lockedCargo = cargoId;
            best = units;
          }
        }
      }
      const targetCargo = lockedCargo;
      if (targetCargo !== null && allowedCargo(targetCargo, rule, nextVehicle, lockedCargo)) {
        // Consume world public lots at the stop first, then extra local supply.
        const remainingWorld: CargoLot[] = [];
        for (const lot of nextWorld.lots) {
          const lotRoom = space.room(targetCargo);
          if (
            lotRoom > 0 &&
            lotVisibleSupply(lot) &&
            lot.stopId === options.stopId &&
            lot.cargoId === targetCargo
          ) {
            const take = space.take(targetCargo, Math.min(lot.amount, lotRoom));
            if (take <= 0) {
              remainingWorld.push(lot);
              continue;
            }
            const newId = nextWorld.nextLotId++;
            const movedLot: CargoLot = {
              ...cloneLot(lot),
              id: newId,
              amount: take,
              stopId: null,
              ownerCompanyId: nextWorld.companyId,
            };
            nextWorld.trips[newId] = { legs: [], storageTicks: 0 };
            nextVehicle.lots.push(movedLot);
            addAmount(loaded, targetCargo, take);
            if (take < lot.amount) remainingWorld.push({ ...lot, amount: lot.amount - take });
            continue;
          }
          remainingWorld.push(lot);
        }
        nextWorld.lots = remainingWorld;
        for (let i = 0; i < extraLocal.length && space.room(targetCargo) > 0; i++) {
          const lot = extraLocal[i];
          if (lot.cargoId !== targetCargo) continue;
          const take = space.take(targetCargo, lot.amount);
          if (take <= 0) continue;
          const newId = nextWorld.nextLotId++;
          const movedLot: CargoLot = {
            ...cloneLot(lot),
            id: newId,
            amount: take,
            stopId: null,
            ownerCompanyId: nextWorld.companyId,
          };
          nextWorld.trips[newId] = { legs: [], storageTicks: 0 };
          nextVehicle.lots.push(movedLot);
          addAmount(loaded, targetCargo, take);
          lot.amount -= take;
        }
      }
    }

    if (rule.load === 'full' && capacity !== null) {
      const total = vehicleTotal(nextVehicle);
      if (total < capacity) {
        const refill = options.refill ?? {};
        let possible = 0;
        for (const [cargoId, units] of Object.entries(refill)) {
          if (!allowedCargo(cargoId, rule, nextVehicle, lockedCargo)) continue;
          possible += Math.min(units, space.room(cargoId));
        }
        waitingForFullLoad = possible > 0;
      }
    }
  }

  const movedUnits = totalCargoAmount(loaded) + totalCargoAmount(sold) + totalCargoAmount(transferred);
  dwellTicks = info.usesWaitTicks
    ? rule.waitTicks
    : waitingForFullLoad
      ? 0
      : loadingDwellTicks(SETTINGS.stationDwellTicks, movedUnits, options.loading);
  if (skipped) dwellTicks = 0;
  return result();
}

// --- Hub cargo aging and spoilage ---

/**
 * Age company hub store cargo by whole ticks. Each eligible lot gets older; lots that reach
 * their spoil age are removed. Surviving lots get the ticks added to their hub storage ticks,
 * so final payment counts hub wait time as trip time. Public supply and rival lots are not
 * changed. Pure: returns a new world.
 */
export function ageHubStoreCargo(
  world: TransferWorld,
  ticks: number,
  hubStopIds?: readonly StopId[],
): TransferWorld {
  const inputErrors = validateInputs(world, { lots: [] }, []);
  if (inputErrors.length > 0) throw new Error(inputErrors.join(' '));
  if (!isNonNegativeInt(ticks)) throw new Error('Hub cargo ticks must be a non-negative integer.');
  const stopFilter = hubStopIds ? new Set(hubStopIds) : null;
  const next = cloneWorld(world);
  const lots: CargoLot[] = [];
  for (const lot of next.lots) {
    const inHub =
      lot.ownerCompanyId === world.companyId &&
      lot.stopId !== null &&
      (stopFilter === null || stopFilter.has(lot.stopId));
    if (!inHub) {
      lots.push(lot);
      continue;
    }
    const aged = ageLot(lot, ticks);
    if (aged === null) {
      delete next.trips[lot.id];
      continue;
    }
    aged.ownerCompanyId = next.companyId;
    const trip = next.trips[lot.id] ?? { legs: [], storageTicks: 0 };
    trip.storageTicks += ticks;
    next.trips[lot.id] = trip;
    lots.push(aged);
  }
  next.lots = lots;
  return next;
}

// Re-export helpers for callers that keep transfer types near route orders.
export type { SavedOrderRule };
