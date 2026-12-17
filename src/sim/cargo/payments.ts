// Delivery payment engine. Plain TypeScript, no Three.js. All results are plain JSON data.
//
// Payment for one delivery:
//   base = deliveryFee + payRatePerUnitPerTile * units * distance * timeFactor
//   payment = round(base * classMultiplier * suitabilityMultiplier * freshnessFactor)
//
// - Distance is the total tiles across all legs (at least PAYMENT_RULES.minDistanceTiles).
// - Trip time is the total ticks since the cargo left its source, across all legs and any
//   hub storage (FLT-015 amendment). It is compared with the trip time at the delivering
//   vehicle's top speed for its mode: ECONOMY.timeFactorMax on time, down to timeFactorMin.
// - Cargo class and pay rate come from the live cargo data (CRG-001).
// - Suitability is checked per mode against the delivering vehicle's units: for a train, the
//   locomotive carries nothing and wagons carry their own cargo classes; trucks, planes and
//   boats use the type cargo classes. A vehicle with no unit that carries the cargo class gets
//   the reduced unsuitable multiplier.
// - Freshness is the CRG-008 value factor from the cargo age. Spoiled cargo pays 0.
// - Money is whole dollars. Fresh general cargo carried by a suitable vehicle pays the same as
//   the live single-truck formula.

import { CARGO_CLASS_PAY_MULTIPLIERS, ECONOMY, PAYMENT_RULES } from '../../data/costs';
import { SETTINGS } from '../../data/settings';
import type { CargoClass, VehicleType } from '../../data/vehicles/types';
import { canCarryCargoClass, getBaseSpeed } from '../fleet/stats';
import { TRANSPORT_KINDS, type TransportKind } from '../fleet/types';
import { cargoValueFactor } from './lots';
import { getSimCargo } from './types';

/** A delivering vehicle: a truck, plane or boat (one unit), or a train (loco and wagons). */
export interface PaymentVehicle {
  transport: TransportKind;
  /** Vehicle type of each unit. All units must match the vehicle transport. */
  unitTypes: readonly VehicleType[];
}

/** One leg of a cargo trip. */
export interface TripLeg {
  /** Tiles traveled on this leg. */
  distanceTiles: number;
  /** Whole ticks spent on this leg, including dwell and storage before the next leg. */
  tripTicks: number;
}

/** Total distance and trip time across all legs of one cargo trip. */
export interface TripTotals {
  distanceTiles: number;
  tripTicks: number;
}

export interface PaymentInput {
  cargoId: string;
  /** Whole cargo units delivered; at least 1. */
  amount: number;
  /** Total tiles the cargo traveled across all legs since it left its source. */
  distanceTiles: number;
  /** Whole ticks since the cargo left its source, across all legs and hub storage. */
  tripTicks: number;
  /** Delivering vehicle. Suitability is checked against its mode and units. */
  vehicle: PaymentVehicle;
  /** Cargo age in ticks for the CRG-008 freshness factor. Default 0 (fresh). */
  ageTicks?: number;
}

/** Full payment breakdown, ready for the UI and for tests. */
export interface PaymentResult {
  cargoId: string;
  cargoClass: CargoClass;
  amount: number;
  /** Total distance passed in. */
  distanceTiles: number;
  /** Distance used for pay (at least PAYMENT_RULES.minDistanceTiles). */
  effectiveDistance: number;
  tripTicks: number;
  ageTicks: number;
  vehicleTransport: TransportKind;
  /** Vehicle top speed for its mode in tiles per second. */
  speedTilesPerSec: number;
  /** Trip time a perfect run takes for the distance at that speed. */
  idealTicks: number;
  /** Extra trip time share above the ideal time; 0 when on time. */
  lateness: number;
  timeFactor: number;
  classMultiplier: number;
  /** True when at least one unit of the vehicle can carry the cargo class in its mode. */
  suitable: boolean;
  suitabilityMultiplier: number;
  /** CRG-008 value factor from the cargo age (1 fresh, 0 spoiled). */
  freshnessFactor: number;
  /** Whole dollar payment; 0 for spoiled cargo. */
  payment: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertDistance(distanceTiles: unknown): asserts distanceTiles is number {
  if (
    typeof distanceTiles !== 'number' ||
    !Number.isFinite(distanceTiles) ||
    distanceTiles < 0
  ) {
    throw new Error('Trip distance must be a number that is zero or more.');
  }
}

function assertTripTicks(tripTicks: unknown): asserts tripTicks is number {
  if (typeof tripTicks !== 'number' || !Number.isInteger(tripTicks) || tripTicks < 0) {
    throw new Error('Trip ticks must be a whole number that is zero or more.');
  }
}

function assertPaymentVehicle(vehicle: PaymentVehicle): void {
  if (!isRecord(vehicle)) throw new Error('Payment vehicle is missing.');
  const transport = (vehicle as { transport?: unknown }).transport;
  if (typeof transport !== 'string' || !(TRANSPORT_KINDS as readonly string[]).includes(transport)) {
    throw new Error(`Unknown vehicle transport: ${String(transport)}.`);
  }
  const unitTypes = (vehicle as { unitTypes?: unknown }).unitTypes;
  if (!Array.isArray(unitTypes) || unitTypes.length === 0) {
    throw new Error('Payment vehicle needs at least one unit type.');
  }
  for (const rawUnit of unitTypes as readonly unknown[]) {
    if (!isRecord(rawUnit)) {
      throw new Error('Each payment vehicle unit must be a vehicle type object.');
    }
    const unit = rawUnit as unknown as VehicleType;
    if (typeof unit.id !== 'string' || unit.id.length === 0) {
      throw new Error('Each payment vehicle unit needs an id.');
    }
    if (unit.transport !== transport) {
      throw new Error(`Vehicle unit ${unit.id} is not a ${transport}.`);
    }
  }
}

function vehicleCarriesClass(vehicle: PaymentVehicle, cargoClass: CargoClass): boolean {
  for (const unit of vehicle.unitTypes) {
    // Train locomotives carry no cargo; wagons carry their own classes.
    if (unit.transport === 'train' && unit.role === 'loco') continue;
    if (Array.isArray(unit.cargoClasses) && canCarryCargoClass(unit, cargoClass)) return true;
  }
  return false;
}

/**
 * Top speed of a delivering vehicle in tiles per second for its mode.
 * A truck, plane or boat uses its unit speed. A train uses the lowest unit speed:
 * the locomotive top speed and the wagon speed limits.
 */
export function vehicleTopSpeed(vehicle: PaymentVehicle): number {
  assertPaymentVehicle(vehicle);
  let top = Infinity;
  for (const rawUnit of vehicle.unitTypes as readonly unknown[]) {
    const unit = rawUnit as VehicleType;
    const speed = getBaseSpeed(unit);
    if (typeof speed !== 'number' || !Number.isFinite(speed) || speed <= 0) {
      throw new Error(`Vehicle unit ${unit.id} needs a speed greater than 0.`);
    }
    if (speed < top) top = speed;
  }
  return top;
}

/**
 * True when at least one unit of the vehicle can carry the cargo class in the vehicle's mode.
 * Train locomotives never count; wagons do.
 */
export function vehicleCanCarryCargo(vehicle: PaymentVehicle, cargoId: string): boolean {
  const cargo = getSimCargo(cargoId);
  assertPaymentVehicle(vehicle);
  return vehicleCarriesClass(vehicle, cargo.cargoClass);
}

/**
 * Sum trip legs and hub storage into the totals payment uses.
 * Storage ticks count as trip time, so cargo that waits in a hub still loses time factor.
 */
export function tripTotals(legs: readonly TripLeg[], storageTicks = 0): TripTotals {
  if (!Array.isArray(legs)) throw new Error('Trip legs must be a list.');
  if (typeof storageTicks !== 'number' || !Number.isInteger(storageTicks) || storageTicks < 0) {
    throw new Error('Hub storage ticks must be a whole number that is zero or more.');
  }
  let distanceTiles = 0;
  let tripTicks = storageTicks;
  for (const rawLeg of legs as readonly unknown[]) {
    if (!isRecord(rawLeg)) throw new Error('Each trip leg must be an object.');
    const leg = rawLeg as unknown as TripLeg;
    assertDistance(leg.distanceTiles);
    assertTripTicks(leg.tripTicks);
    distanceTiles += leg.distanceTiles;
    tripTicks += leg.tripTicks;
  }
  return { distanceTiles, tripTicks };
}

/** Payment for one delivery with a full breakdown. */
export function calculatePayment(input: PaymentInput): PaymentResult {
  if (!isRecord(input)) throw new Error('Payment input is missing.');
  const raw = input as unknown as PaymentInput;
  const cargo = getSimCargo(raw.cargoId);
  if (typeof raw.amount !== 'number' || !Number.isInteger(raw.amount) || raw.amount < 1) {
    throw new Error('Payment amount must be a whole number that is at least 1.');
  }
  assertDistance(raw.distanceTiles);
  assertTripTicks(raw.tripTicks);
  const ageTicks = raw.ageTicks === undefined ? 0 : raw.ageTicks;
  // CRG-008 value factor: validates the cargo and the age ticks.
  const freshnessFactor = cargoValueFactor(cargo.id, ageTicks);
  assertPaymentVehicle(raw.vehicle);
  const speedTilesPerSec = vehicleTopSpeed(raw.vehicle);
  const effectiveDistance = Math.max(PAYMENT_RULES.minDistanceTiles, raw.distanceTiles);
  const idealTicks = (effectiveDistance / speedTilesPerSec) * SETTINGS.ticksPerSecond;
  const lateness =
    raw.tripTicks > idealTicks
      ? (raw.tripTicks - idealTicks) / Math.max(1, idealTicks)
      : 0;
  const timeFactor = Math.max(
    ECONOMY.timeFactorMin,
    Math.min(ECONOMY.timeFactorMax, ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * lateness),
  );
  const classMultiplier = CARGO_CLASS_PAY_MULTIPLIERS[cargo.cargoClass];
  const suitable = vehicleCarriesClass(raw.vehicle, cargo.cargoClass);
  const suitabilityMultiplier = suitable
    ? PAYMENT_RULES.suitableMultiplier
    : PAYMENT_RULES.unsuitableMultiplier;
  const base =
    ECONOMY.deliveryFee +
    cargo.payRatePerUnitPerTile * raw.amount * effectiveDistance * timeFactor;
  const payment = Math.max(
    0,
    Math.round(base * classMultiplier * suitabilityMultiplier * freshnessFactor),
  );
  return {
    cargoId: cargo.id,
    cargoClass: cargo.cargoClass,
    amount: raw.amount,
    distanceTiles: raw.distanceTiles,
    effectiveDistance,
    tripTicks: raw.tripTicks,
    ageTicks,
    vehicleTransport: raw.vehicle.transport,
    speedTilesPerSec,
    idealTicks,
    lateness,
    timeFactor,
    classMultiplier,
    suitable,
    suitabilityMultiplier,
    freshnessFactor,
    payment,
  };
}
