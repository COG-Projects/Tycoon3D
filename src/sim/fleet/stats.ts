import { getCargo } from '../../data/cargo/catalog';
import { SETTINGS } from '../../data/settings';
import { VEHICLE_STAT_RULES } from '../../data/vehicles/stats';
import type { CargoClass, VehicleType } from '../../data/vehicles/types';
import type { CargoLoad } from '../types';

// Pure vehicle stat rules for every transport kind. Plain TypeScript, no Three.js.
// Capacity, speed, hill power, running cost, cargo class and reliability read the
// accepted vehicle registry schema so trucks, trains, planes and boats share one rule set.

// --- Capacity and cargo classes ---

// A vehicle unit can carry cargo only when its cargo class matches its cargoClasses list.
// A train locomotive carries no cargo; wagons carry cargo in the consist.
export function canCarryCargoClass(type: VehicleType, cargoClass: CargoClass): boolean {
  if (type.transport === 'train') {
    if (type.role === 'loco') return false;
    return type.cargoClasses.includes(cargoClass);
  }
  return type.cargoClasses.includes(cargoClass);
}

// Cargo ID lookup from the accepted cargo catalog. Unknown cargo IDs throw there.
export function canCarryCargo(type: VehicleType, cargoId: string): boolean {
  return canCarryCargoClass(type, getCargo(cargoId).cargoClass);
}

// Cargo units one unit can hold. Train locomotives carry no cargo, so their capacity is 0.
export function getVehicleCapacity(type: VehicleType): number {
  if (type.transport === 'train') {
    return type.role === 'wagon' ? type.capacity : 0;
  }
  return type.capacity;
}

// Whole cargo units that can be loaded into one unit now.
// Returns 0 for incompatible cargo, a different cargo already on board, a full unit or bad input.
export function getLoadableUnits(
  type: VehicleType,
  cargoId: string,
  availableUnits: number,
  currentCargo: CargoLoad | null = null,
): number {
  if (!canCarryCargo(type, cargoId)) return 0;
  if (!Number.isFinite(availableUnits) || availableUnits <= 0) return 0;
  const capacity = getVehicleCapacity(type);
  if (capacity <= 0) return 0;
  if (currentCargo !== null && currentCargo.typeId !== cargoId) return 0;
  const current =
    currentCargo === null || !Number.isFinite(currentCargo.amount)
      ? 0
      : Math.max(0, Math.floor(currentCargo.amount));
  const room = capacity - current;
  if (room <= 0) return 0;
  return Math.min(Math.floor(availableUnits), room);
}

// --- Speed and hill power ---

// Top speed on level ground in tiles per second.
export function getBaseSpeed(type: VehicleType): number {
  if (type.transport === 'train') {
    return type.role === 'loco' ? type.maxSpeed : type.speedLimit;
  }
  return type.speedTilesPerSec;
}

// Hill rating 1..5 for trucks and locomotive units. Planes, boats and wagons have no hill rating.
export function getHillRating(type: VehicleType): number | null {
  if (type.transport === 'truck') return type.hill;
  if (type.transport === 'train' && type.role === 'loco') return type.hill;
  return null;
}

// Climb grade in grade points from a height step. Downhill, flat and bad input give 0.
export function getClimbGrade(fromHeight: number, toHeight: number): number {
  if (!Number.isFinite(fromHeight) || !Number.isFinite(toHeight)) return 0;
  const rise = (toHeight - fromHeight) / VEHICLE_STAT_RULES.heightStepsPerGrade;
  return Math.max(0, Math.floor(rise));
}

// Speed factor for a climb grade. A grade at or below the hill rating keeps full speed.
// Each extra grade point slows the vehicle by hillSpeedPenaltyPerStep, down to the floor.
// Planes, boats and wagons ignore grades here and keep factor 1.
export function getHillSpeedFactor(type: VehicleType, grade: number): number {
  const hill = getHillRating(type);
  if (hill === null) return 1;
  const climb = Number.isFinite(grade) ? Math.max(0, Math.floor(grade)) : 0;
  const shortfall = Math.max(0, climb - hill);
  if (shortfall === 0) return 1;
  return Math.max(
    VEHICLE_STAT_RULES.minHillSpeedFactor,
    1 - shortfall * VEHICLE_STAT_RULES.hillSpeedPenaltyPerStep,
  );
}

// Speed on a grade in tiles per second.
export function getEffectiveSpeed(type: VehicleType, grade = 0): number {
  return getBaseSpeed(type) * getHillSpeedFactor(type, grade);
}

// --- Running cost ---

export function getRunningCostPerDay(type: VehicleType): number {
  return type.runningCostPerDay;
}

// One unit charges its daily running cost evenly across the 20 ticks of a game day.
export function getRunningCostPerTick(type: VehicleType): number {
  return type.runningCostPerDay / SETTINGS.ticksPerDay;
}

// Running cost for a whole number of ticks. Non-finite and negative ticks count as 0.
export function getRunningCostForTicks(type: VehicleType, ticks: number): number {
  const count = Number.isFinite(ticks) ? Math.max(0, Math.floor(ticks)) : 0;
  return (type.runningCostPerDay * count) / SETTINGS.ticksPerDay;
}

// --- Reliability ---

// Effective reliability 0..1 from base reliability and unit condition 0..1.
// Full condition keeps base reliability; lower condition lowers it in a straight line.
export function getEffectiveReliability(type: VehicleType, condition: number): number {
  const clamped = Number.isFinite(condition) ? Math.min(1, Math.max(0, condition)) : 0;
  return type.reliability * clamped;
}
