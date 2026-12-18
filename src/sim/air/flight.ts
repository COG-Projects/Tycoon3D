import type { TileCoord } from '../types';
import { airportAcceptsAircraft, isAirportKind, type AirportKind } from './airports';

// RD-020 flight paths. Plain TypeScript, no Three.js.
//
// Flight legs are direct segments between two airports. A leg is valid when the straight-line
// distance is no greater than the aircraft range and both airports are large enough for the
// aircraft (plane.minAirport). Flight time covers takeoff, cruise and landing ticks.
//
// Runway occupancy (one movement at a time, extra planes queue in the air) lives in
// AirportRunwayController (airports.ts).

export const FLIGHT_RULES = Object.freeze({
  ticksPerSecond: 10,
  takeoffTicks: 20,
  landingTicks: 20,
  minDistanceTiles: 1,
});

export type FlightPhase = 'takeoff' | 'cruise' | 'landing' | 'done';

export interface FlightLeg {
  readonly ok: boolean;
  readonly error?: string;
  readonly distance: number;
  readonly ticks: number;
  readonly takeoffTicks: number;
  readonly cruiseTicks: number;
  readonly landingTicks: number;
}

export interface FlightProgress {
  readonly phase: FlightPhase;
  readonly progress: number; // 0..1 along the whole leg
  readonly x: number;
  readonly y: number;
}

function isWholeCoord(value: unknown): value is TileCoord {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TileCoord).x === 'number' &&
    Number.isInteger((value as TileCoord).x) &&
    typeof (value as TileCoord).y === 'number' &&
    Number.isInteger((value as TileCoord).y)
  );
}

/** Straight-line distance in tiles between two tile coordinates. */
export function flightDistance(from: TileCoord, to: TileCoord): number {
  if (!isWholeCoord(from) || !isWholeCoord(to)) return 0;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** True when the airport kind can serve this aircraft's minimum airport class. */
export function airportSizeOk(airportKind: AirportKind, minAirport: AirportKind): boolean {
  if (!isAirportKind(airportKind) || !isAirportKind(minAirport)) return false;
  const ranks: Record<AirportKind, number> = {
    airstrip: 0,
    regional: 1,
    international: 2,
    hangar: -1,
  };
  if (ranks[airportKind] < 0) return false;
  return ranks[airportKind] >= ranks[minAirport];
}

/** Validate and time a flight leg. */
export function planFlightLeg(options: {
  from: TileCoord;
  to: TileCoord;
  range: number;
  speedTilesPerSec: number;
  minAirport: AirportKind;
  fromAirportKind: AirportKind;
  toAirportKind: AirportKind;
}): FlightLeg {
  const { from, to, range, speedTilesPerSec, minAirport, fromAirportKind, toAirportKind } = options;
  if (!isWholeCoord(from) || !isWholeCoord(to)) {
    return Object.freeze({ ok: false, error: 'Flight endpoints must be tile coordinates.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  if (typeof range !== 'number' || !Number.isFinite(range) || range < 0) {
    return Object.freeze({ ok: false, error: 'Aircraft range must be a non-negative number.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  if (typeof speedTilesPerSec !== 'number' || !Number.isFinite(speedTilesPerSec) || speedTilesPerSec <= 0) {
    return Object.freeze({ ok: false, error: 'Aircraft speed must be positive.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  if (from.x === to.x && from.y === to.y) {
    return Object.freeze({ ok: false, error: 'Flight leg needs two different airports.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  if (!airportSizeOk(fromAirportKind, minAirport)) {
    return Object.freeze({ ok: false, error: 'Departure airport is too small for this aircraft.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  if (!airportSizeOk(toAirportKind, minAirport)) {
    return Object.freeze({ ok: false, error: 'Destination airport is too small for this aircraft.', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  const distance = flightDistance(from, to);
  if (distance > range) {
    return Object.freeze({ ok: false, error: 'Flight leg exceeds aircraft range.', distance, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 });
  }
  const takeoffTicks = FLIGHT_RULES.takeoffTicks;
  const landingTicks = FLIGHT_RULES.landingTicks;
  const cruiseTicks = Math.max(1, Math.round((distance / speedTilesPerSec) * FLIGHT_RULES.ticksPerSecond));
  const ticks = takeoffTicks + cruiseTicks + landingTicks;
  return Object.freeze({ ok: true, distance, ticks, takeoffTicks, cruiseTicks, landingTicks });
}

/** Phase of a flight leg at the given elapsed tick. */
export function flightPhase(elapsedTicks: number, leg: FlightLeg): FlightPhase {
  if (!leg.ok) return 'done';
  if (elapsedTicks < 0) return 'takeoff';
  if (elapsedTicks >= leg.ticks) return 'done';
  if (elapsedTicks < leg.takeoffTicks) return 'takeoff';
  if (elapsedTicks >= leg.takeoffTicks + leg.cruiseTicks) return 'landing';
  return 'cruise';
}

/** Linear position along a direct flight leg at progress 0..1. */
export function flightPosition(from: TileCoord, to: TileCoord, progress: number): { x: number; y: number } {
  const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return Object.freeze({
    x: from.x + (to.x - from.x) * p,
    y: from.y + (to.y - from.y) * p,
  });
}

/** Position during a flight leg at the given elapsed tick. */
export function flightPositionAtTick(from: TileCoord, to: TileCoord, elapsedTicks: number, leg: FlightLeg): FlightProgress {
  const phase = flightPhase(elapsedTicks, leg);
  let progress = 0;
  if (leg.ok && leg.ticks > 0) {
    if (phase === 'done') progress = 1;
    else if (phase === 'takeoff') progress = 0;
    else if (phase === 'landing') progress = 1;
    else progress = (elapsedTicks - leg.takeoffTicks) / Math.max(1, leg.cruiseTicks);
    progress = Math.min(1, Math.max(0, progress));
  }
  const pos = flightPosition(from, to, progress);
  return Object.freeze({ phase, progress, x: pos.x, y: pos.y });
}

export { airportAcceptsAircraft };
