import { CARGO_BY_ID } from '../../data/cargo/catalog';
import {
  getRailMaxWagons,
  type RailLocoType,
  type RailWagonType,
} from '../../data/vehicles/railTypes';
import { CARGO_CLASSES, isTrainLocoType, isTrainWagonType } from '../../data/vehicles/types';
import type { CargoClass, TrainLocoVehicleType, TrainWagonVehicleType } from '../../data/vehicles/types';
import type { CargoLoad } from '../types';
import { VEHICLE_REGISTRY, type VehicleRegistry } from '../unlocks/registry';
import type { IdSource } from './state';
import {
  canCarryCargoClass,
  getEffectiveReliability,
  getLoadableUnits,
  getRunningCostPerDay,
  getVehicleCapacity,
} from './stats';
import type { DepotKind, VehicleUnit } from './types';

// Train consist rules for rail vehicles. Plain TypeScript, no Three.js.
// A train consist has exactly one locomotive and zero or more wagons.
// Rules follow the FLT-015 design section 3.2:
//   speed = min(loco.maxSpeed, lowest wagon speedLimit)
//   effective hill = max(1, loco.hill - max(0, ceil((loadedWagons - loco.pullFree) / 4)))
//   capacity per cargo class = sum of capacities of wagons that carry the class
//   purchase cost = loco cost + sum of wagon costs
//   running cost per day = loco run cost + sum of wagon run costs
//   reliability = weakest unit effective reliability (base reliability times condition)
// Every helper is pure: inputs are never changed and results hold fresh copies.

export const CONSIST_DEPOT_KIND: DepotKind = 'rail_depot';

// Condition of the locomotive unit. Locomotives carry no cargo.
export interface ConsistLoco {
  typeId: string;
  // Condition 0..1. Service in a rail depot restores it.
  condition: number;
}

// One wagon behind the locomotive.
export interface ConsistWagon {
  typeId: string;
  // Condition 0..1.
  condition: number;
  // Cargo held by this wagon, or null when empty.
  cargo: CargoLoad | null;
}

// A train consist saved with a vehicle. It always holds one locomotive.
export interface TrainConsist {
  loco: ConsistLoco;
  // Wagons in order behind the locomotive. 0 to the locomotive maxWagons (at most 10).
  wagons: ConsistWagon[];
}

export interface ConsistCheckResult {
  ok: boolean;
  errors: string[];
}

export type ConsistActionResult =
  | { ok: true; consist: TrainConsist }
  | { ok: false; errors: string[] };

export type ConsistLoadResult =
  | { ok: true; consist: TrainConsist; loaded: number; remaining: number }
  | { ok: false; errors: string[] };

// Wagon changes happen in a rail depot only.
export interface ConsistActionOptions {
  depotKind: DepotKind;
  registry?: VehicleRegistry;
}

export interface WeakestConsistUnit {
  role: 'loco' | 'wagon';
  // 0 for the locomotive, or the wagon index behind the locomotive.
  index: number;
  typeId: string;
  condition: number;
}

// --- Construction and copying ---

// Build a fresh consist with full condition and no cargo. Throws when the loco or a wagon is
// unknown, has the wrong rail role, or the wagon count passes the locomotive maxWagons.
export function createConsist(
  locoTypeId: unknown,
  wagonTypeIds: readonly unknown[] = [],
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): TrainConsist {
  const errors: string[] = [];
  let locoType: TrainLocoVehicleType | null = null;

  if (!isNonEmptyString(locoTypeId)) {
    errors.push('Train consist needs a locomotive type ID.');
  } else {
    const type = registry.byId.get(locoTypeId);
    if (!type) errors.push(`Unknown vehicle type: ${locoTypeId}.`);
    else if (!isTrainLocoType(type)) errors.push(`Type ${locoTypeId} is not a locomotive.`);
    else locoType = type;
  }

  if (!Array.isArray(wagonTypeIds)) {
    errors.push('Train consist wagons must be a list of wagon type IDs.');
  } else {
    for (const wagonId of wagonTypeIds) {
      if (!isNonEmptyString(wagonId)) {
        errors.push('Train wagon type IDs must be non-empty strings.');
        continue;
      }
      const wagonType = registry.byId.get(wagonId);
      if (!wagonType) errors.push(`Unknown wagon type: ${wagonId}.`);
      else if (!isTrainWagonType(wagonType)) errors.push(`Type ${wagonId} is not a wagon.`);
    }
    if (locoType !== null && wagonTypeIds.length > getRailMaxWagons(locoType)) {
      errors.push(`Locomotive ${locoType.id} can pull at most ${getRailMaxWagons(locoType)} wagons.`);
    }
  }

  if (errors.length > 0) throw new Error(errors.join(' '));

  return {
    loco: { typeId: locoTypeId as string, condition: 1 },
    wagons: (wagonTypeIds as string[]).map((typeId) => ({ typeId, condition: 1, cargo: null })),
  };
}

// Deep copy of a consist. Cargo objects and wagon objects are fresh.
export function copyConsist(consist: TrainConsist): TrainConsist {
  if (!isRecord(consist) || !isRecord(consist.loco) || !Array.isArray(consist.wagons)) {
    throw new Error('Invalid train consist.');
  }
  return {
    loco: { typeId: consist.loco.typeId, condition: consist.loco.condition },
    wagons: consist.wagons.map((wagon) => copyWagon(wagon)),
  };
}

function copyWagon(wagon: ConsistWagon): ConsistWagon {
  return {
    typeId: wagon.typeId,
    condition: wagon.condition,
    cargo: wagon.cargo === null ? null : { typeId: wagon.cargo.typeId, amount: wagon.cargo.amount },
  };
}

// --- Consist rules ---

// Train speed: min(loco.maxSpeed, lowest wagon speedLimit). A lone locomotive uses maxSpeed.
export function getConsistSpeed(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  let speed = locoTypeFor(valid, registry).maxSpeed;
  for (const wagon of valid.wagons) {
    speed = Math.min(speed, wagonTypeFor(wagon, registry).speedLimit);
  }
  return speed;
}

// Count wagons that hold cargo. A wagon counts as loaded when it holds cargo with amount > 0.
export function getLoadedWagonCount(consist: TrainConsist): number {
  if (!isRecord(consist) || !Array.isArray(consist.wagons)) throw new Error('Invalid train consist.');
  let count = 0;
  for (const wagon of consist.wagons) {
    if (!isRecord(wagon)) throw new Error('Invalid train consist.');
    const cargo = wagon.cargo;
    if (cargo !== null) {
      if (!isRecord(cargo) || typeof cargo.amount !== 'number' || !Number.isFinite(cargo.amount)) {
        throw new Error('Invalid train consist.');
      }
      if (cargo.amount > 0) count++;
    }
  }
  return count;
}

// Effective hill rating 1..5.
// max(1, loco.hill - max(0, ceil((loadedWagons - loco.pullFree) / 4))).
// loadedWagons defaults to the count of loaded wagons in the consist.
export function getConsistEffectiveHill(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
  loadedWagons?: number,
): number {
  const valid = requireConsist(consist, registry);
  const loco = locoTypeFor(valid, registry);
  const loaded = resolveLoadedWagons(valid, loadedWagons);
  const over = Math.max(0, loaded - loco.pullFree);
  const drop = over === 0 ? 0 : Math.ceil(over / 4);
  return Math.max(1, loco.hill - drop);
}

function resolveLoadedWagons(consist: TrainConsist, loadedWagons: number | undefined): number {
  if (loadedWagons === undefined || typeof loadedWagons !== 'number' || !Number.isFinite(loadedWagons)) {
    return getLoadedWagonCount(consist);
  }
  return Math.min(consist.wagons.length, Math.max(0, Math.floor(loadedWagons)));
}

// Total wagon capacity: sum of all wagon capacities. Locomotives carry no cargo.
export function getConsistCapacity(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  let total = 0;
  for (const wagon of valid.wagons) {
    total += getVehicleCapacity(wagonTypeFor(wagon, registry));
  }
  return total;
}

// Total capacity per cargo class. Each wagon adds its capacity to every class it can carry.
export function getConsistCapacityByCargoClass(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): Record<CargoClass, number> {
  const valid = requireConsist(consist, registry);
  const totals = {} as Record<CargoClass, number>;
  for (const cls of CARGO_CLASSES) totals[cls] = 0;
  for (const wagon of valid.wagons) {
    const type = wagonTypeFor(wagon, registry);
    const capacity = getVehicleCapacity(type);
    for (const cls of type.cargoClasses) totals[cls] += capacity;
  }
  return totals;
}

// Capacity of wagons that can carry one cargo ID. Unknown cargo IDs throw.
export function getConsistCapacityForCargo(
  consist: unknown,
  cargoId: string,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  if (typeof cargoId !== 'string') throw new Error(`Unknown cargo type: ${String(cargoId)}.`);
  const cargo = CARGO_BY_ID.get(cargoId);
  if (!cargo) throw new Error(`Unknown cargo type: ${cargoId}.`);
  let total = 0;
  for (const wagon of valid.wagons) {
    const type = wagonTypeFor(wagon, registry);
    if (canCarryCargoClass(type, cargo.cargoClass)) total += getVehicleCapacity(type);
  }
  return total;
}

// Purchase cost: locomotive cost plus the cost of every wagon. Whole dollars.
export function getConsistPurchaseCost(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  let total = locoTypeFor(valid, registry).purchaseCost;
  for (const wagon of valid.wagons) total += wagonTypeFor(wagon, registry).purchaseCost;
  return total;
}

// Running cost per game day: locomotive run cost plus every wagon run cost.
export function getConsistRunningCostPerDay(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  let total = getRunningCostPerDay(locoTypeFor(valid, registry));
  for (const wagon of valid.wagons) total += getRunningCostPerDay(wagonTypeFor(wagon, registry));
  return total;
}

// Weakest unit by condition. Ties keep the earlier unit: the locomotive first, then wagons.
export function getWeakestUnit(consist: TrainConsist): WeakestConsistUnit {
  if (!isRecord(consist) || !isRecord(consist.loco) || !Array.isArray(consist.wagons)) {
    throw new Error('Invalid train consist.');
  }
  if (!isNonEmptyString(consist.loco.typeId) || !isCondition(consist.loco.condition)) {
    throw new Error('Invalid train consist.');
  }
  let weakest: WeakestConsistUnit = {
    role: 'loco',
    index: 0,
    typeId: consist.loco.typeId,
    condition: consist.loco.condition,
  };
  consist.wagons.forEach((wagon, index) => {
    if (!isRecord(wagon) || !isNonEmptyString(wagon.typeId) || !isCondition(wagon.condition)) {
      throw new Error('Invalid train consist.');
    }
    if (wagon.condition < weakest.condition) {
      weakest = { role: 'wagon', index, typeId: wagon.typeId, condition: wagon.condition };
    }
  });
  return weakest;
}

// Train condition: the lowest condition across the locomotive and all wagons.
export function getConsistCondition(consist: TrainConsist): number {
  return getWeakestUnit(consist).condition;
}

// Train reliability for breakdown checks: the weakest unit effective reliability.
// Each unit uses base reliability times its own condition.
export function getConsistReliability(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): number {
  const valid = requireConsist(consist, registry);
  let reliability = getEffectiveReliability(locoTypeFor(valid, registry), valid.loco.condition);
  for (const wagon of valid.wagons) {
    reliability = Math.min(
      reliability,
      getEffectiveReliability(wagonTypeFor(wagon, registry), wagon.condition),
    );
  }
  return reliability;
}

// --- Rail depot actions ---

// Add a wagon behind the last wagon. Needs a rail depot and obeys the locomotive maxWagons.
export function addWagon(
  consist: unknown,
  wagonTypeId: unknown,
  options: ConsistActionOptions,
): ConsistActionResult {
  const context = checkContext(options);
  const errors = [...context.errors];
  const registry = context.registry;
  errors.push(...validateConsist(consist, registry).errors);

  const wagonType = resolveWagonType(wagonTypeId, registry, errors);
  if (errors.length === 0 && wagonType !== null) {
    const valid = consist as TrainConsist;
    const loco = locoTypeFor(valid, registry);
    const max = getRailMaxWagons(loco);
    if (valid.wagons.length >= max) {
      errors.push(`Locomotive ${loco.id} can pull at most ${max} wagons.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const next = copyConsist(consist as TrainConsist);
  next.wagons.push({ typeId: (wagonType as TrainWagonVehicleType).id, condition: 1, cargo: null });
  return { ok: true, consist: next };
}

// Remove the wagon at index. Needs a rail depot. The locomotive stays, and a wagon must be empty.
export function removeWagon(
  consist: unknown,
  wagonIndex: number,
  options: ConsistActionOptions,
): ConsistActionResult {
  const context = checkContext(options);
  const errors = [...context.errors];
  const registry = context.registry;
  errors.push(...validateConsist(consist, registry).errors);

  if (errors.length === 0) {
    const valid = consist as TrainConsist;
    if (!isInt(wagonIndex) || wagonIndex < 0 || wagonIndex >= valid.wagons.length) {
      errors.push(`Wagon index ${describe(wagonIndex)} is out of range.`);
    } else {
      const wagon = valid.wagons[wagonIndex];
      if (wagon.cargo !== null && wagon.cargo.amount > 0) {
        errors.push(
          `Wagon ${wagonIndex} still holds ${wagon.cargo.amount} ${wagon.cargo.typeId}. Unload it before removal.`,
        );
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const next = copyConsist(consist as TrainConsist);
  next.wagons.splice(wagonIndex, 1);
  return { ok: true, consist: next };
}

// Swap the wagon at index for another wagon type. Needs a rail depot.
// The condition stays. Cargo stays when the new wagon type can carry it and has room for it.
export function swapWagon(
  consist: unknown,
  wagonIndex: number,
  newWagonTypeId: unknown,
  options: ConsistActionOptions,
): ConsistActionResult {
  const context = checkContext(options);
  const errors = [...context.errors];
  const registry = context.registry;
  errors.push(...validateConsist(consist, registry).errors);

  const newType = resolveWagonType(newWagonTypeId, registry, errors);
  if (errors.length === 0 && newType !== null) {
    const valid = consist as TrainConsist;
    if (!isInt(wagonIndex) || wagonIndex < 0 || wagonIndex >= valid.wagons.length) {
      errors.push(`Wagon index ${describe(wagonIndex)} is out of range.`);
    } else {
      const wagon = valid.wagons[wagonIndex];
      if (wagon.cargo !== null && wagon.cargo.amount > 0) {
        const cargo = CARGO_BY_ID.get(wagon.cargo.typeId);
        if (cargo && !canCarryCargoClass(newType, cargo.cargoClass)) {
          errors.push(`Wagon ${wagonIndex} holds ${wagon.cargo.typeId}, which ${newType.id} cannot carry.`);
        } else if (wagon.cargo.amount > newType.capacity) {
          errors.push(
            `Wagon ${wagonIndex} load ${wagon.cargo.amount} exceeds ${newType.id} capacity ${newType.capacity}.`,
          );
        }
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const next = copyConsist(consist as TrainConsist);
  next.wagons[wagonIndex].typeId = (newType as TrainWagonVehicleType).id;
  return { ok: true, consist: next };
}

// Empty one wagon in a rail depot. The wagon type, condition and other wagons stay the same.
export function unloadWagon(
  consist: unknown,
  wagonIndex: number,
  options: ConsistActionOptions,
): ConsistActionResult {
  const context = checkContext(options);
  const errors = [...context.errors];
  const registry = context.registry;
  errors.push(...validateConsist(consist, registry).errors);

  if (errors.length === 0) {
    const valid = consist as TrainConsist;
    if (!isInt(wagonIndex) || wagonIndex < 0 || wagonIndex >= valid.wagons.length) {
      errors.push(`Wagon index ${describe(wagonIndex)} is out of range.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const next = copyConsist(consist as TrainConsist);
  next.wagons[wagonIndex].cargo = null;
  return { ok: true, consist: next };
}

// --- Mixed-wagon loading ---

// Load cargo into a train. Wagons fill in order behind the locomotive.
// A wagon takes cargo only when its cargo classes match and it is empty or already holds the same
// cargo. Incompatible wagons and the locomotive stay unchanged. The input consist is not changed.
export function loadConsistCargo(
  consist: unknown,
  cargoId: unknown,
  availableUnits: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): ConsistLoadResult {
  const errors = validateConsist(consist, registry).errors.slice();

  if (!isNonEmptyString(cargoId)) {
    errors.push('Cargo ID must be a non-empty string.');
  } else if (!CARGO_BY_ID.has(cargoId)) {
    errors.push(`Unknown cargo type: ${cargoId}.`);
  }
  if (typeof availableUnits !== 'number' || !Number.isFinite(availableUnits) || availableUnits < 0) {
    errors.push('Available units must be a non-negative finite number.');
  }
  if (errors.length > 0) return { ok: false, errors };

  const next = copyConsist(consist as TrainConsist);
  let remaining = Math.floor(availableUnits);
  const start = remaining;
  for (const wagon of next.wagons) {
    if (remaining <= 0) break;
    const type = wagonTypeFor(wagon, registry);
    const take = getLoadableUnits(type, cargoId as string, remaining, wagon.cargo);
    if (take <= 0) continue;
    const current = wagon.cargo === null ? 0 : wagon.cargo.amount;
    wagon.cargo = { typeId: cargoId as string, amount: current + take };
    remaining -= take;
  }
  return { ok: true, consist: next, loaded: start - remaining, remaining };
}

// --- Validation and save helpers ---

// Check unknown data as a TrainConsist against a vehicle registry.
// Checks one locomotive, wagon count, wagon roles, conditions, cargo fit and cargo capacity.
export function validateConsist(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): ConsistCheckResult {
  const errors: string[] = [];
  if (!isRecord(consist)) return { ok: false, errors: ['Train consist must be an object.'] };

  const locoRaw = consist.loco;
  let locoType: RailLocoType | null = null;
  if (!isRecord(locoRaw)) {
    errors.push('Train consist needs exactly one locomotive.');
  } else {
    const typeId = locoRaw.typeId;
    if (!isNonEmptyString(typeId)) {
      errors.push('Train consist locomotive needs a type ID.');
    } else {
      const type = registry.byId.get(typeId);
      if (!type) errors.push(`Unknown vehicle type: ${typeId}.`);
      else if (!isTrainLocoType(type)) errors.push(`Type ${typeId} is not a locomotive.`);
      else locoType = type;
    }
    if (!isCondition(locoRaw.condition)) {
      errors.push('Train consist locomotive condition must be between 0 and 1.');
    }
    if ('cargo' in locoRaw && locoRaw.cargo !== undefined && locoRaw.cargo !== null) {
      errors.push('A locomotive cannot hold cargo.');
    }
  }

  const wagonsRaw = consist.wagons;
  if (!Array.isArray(wagonsRaw)) {
    errors.push('Train consist wagons must be a list.');
  } else {
    if (locoType !== null) {
      const max = getRailMaxWagons(locoType);
      if (wagonsRaw.length > max) {
        errors.push(`Locomotive ${locoType.id} can pull at most ${max} wagons.`);
      }
    }
    wagonsRaw.forEach((wagon, index) => {
      const label = `Wagon ${index}`;
      if (!isRecord(wagon)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      let wagonType: RailWagonType | null = null;
      const typeId = wagon.typeId;
      if (!isNonEmptyString(typeId)) {
        errors.push(`${label} needs a type ID.`);
      } else {
        const type = registry.byId.get(typeId);
        if (!type) errors.push(`Unknown wagon type: ${typeId}.`);
        else if (!isTrainWagonType(type)) errors.push(`Type ${typeId} is not a wagon.`);
        else wagonType = type;
      }
      if (!isCondition(wagon.condition)) {
        errors.push(`${label} condition must be between 0 and 1.`);
      }
      const cargo = wagon.cargo;
      if (cargo !== null) {
        if (!isRecord(cargo) || !isNonEmptyString(cargo.typeId) || !isNonNegInt(cargo.amount)) {
          errors.push(`${label} cargo must be null or hold a typeId and a whole non-negative amount.`);
        } else {
          const cargoDef = CARGO_BY_ID.get(cargo.typeId);
          if (!cargoDef) {
            errors.push(`${label} holds unknown cargo ${cargo.typeId}.`);
          } else if (wagonType !== null) {
            if (!canCarryCargoClass(wagonType, cargoDef.cargoClass)) {
              errors.push(`${label} type ${wagonType.id} cannot carry ${cargo.typeId}.`);
            }
            if (cargo.amount > wagonType.capacity) {
              errors.push(`${label} load ${cargo.amount} exceeds capacity ${wagonType.capacity}.`);
            }
          }
        }
      }
    });
  }

  return { ok: errors.length === 0, errors };
}

export function isValidConsist(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): boolean {
  return validateConsist(consist, registry).ok;
}

// Serialize a valid consist to compact JSON. Throws when the consist is invalid.
export function serializeConsist(
  consist: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): string {
  if (!validateConsist(consist, registry).ok) {
    throw new Error('Cannot serialize an invalid train consist.');
  }
  return JSON.stringify(copyConsist(consist as TrainConsist));
}

// Parse serialized consist JSON. Returns null for bad JSON or invalid consist data.
export function parseConsist(
  serialized: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): TrainConsist | null {
  if (typeof serialized !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!validateConsist(raw, registry).ok) return null;
  return copyConsist(raw as TrainConsist);
}

// --- Bridges to saved vehicles and buy drafts ---

// Buy-draft recipe in TrainVehicleDraft fields: lead typeId plus wagonTypeIds.
export interface ConsistRecipe {
  locoTypeId: string;
  wagonTypeIds: string[];
}

// Recipe for a TrainVehicleDraft from a consist. Returns fresh lists.
export function getConsistRecipe(consist: TrainConsist): ConsistRecipe {
  if (!isRecord(consist) || !isRecord(consist.loco) || !Array.isArray(consist.wagons)) {
    throw new Error('Invalid train consist.');
  }
  if (!isNonEmptyString(consist.loco.typeId)) throw new Error('Invalid train consist.');
  const wagonTypeIds: string[] = [];
  for (const wagon of consist.wagons) {
    if (!isRecord(wagon) || !isNonEmptyString(wagon.typeId)) throw new Error('Invalid train consist.');
    wagonTypeIds.push(wagon.typeId);
  }
  return { locoTypeId: consist.loco.typeId, wagonTypeIds };
}

// Read the consist of a saved train vehicle (VehicleState with transport train).
// The locomotive is units[0] and the wagons follow. Unit IDs, mileage and age stay in the save.
export function consistFromVehicle(
  vehicle: unknown,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): TrainConsist {
  if (!isRecord(vehicle) || vehicle.transport !== 'train') {
    throw new Error('consistFromVehicle needs a train vehicle.');
  }
  const units = vehicle.units;
  if (!Array.isArray(units) || units.length === 0) {
    throw new Error('Train vehicle needs at least one unit.');
  }
  const first = units[0];
  if (!isRecord(first)) throw new Error('Train vehicle units must be objects.');
  const candidate: Record<string, unknown> = {
    loco: { typeId: first.typeId, condition: first.condition, cargo: first.cargo ?? null },
    wagons: units.slice(1).map((unit) => {
      if (!isRecord(unit)) return null;
      return { typeId: unit.typeId, condition: unit.condition, cargo: unit.cargo ?? null };
    }),
  };
  const check = validateConsist(candidate, registry);
  if (!check.ok) throw new Error(`Invalid train vehicle consist: ${check.errors.join(' ')}`);
  const valid = candidate as unknown as TrainConsist;
  return {
    loco: { typeId: valid.loco.typeId, condition: valid.loco.condition },
    wagons: valid.wagons.map((wagon) => copyWagon(wagon)),
  };
}

// Convert a consist into fresh VehicleUnit entries for a saved train VehicleState.
// The locomotive unit is first, then the wagons. IDs come from the caller allocator (GameState.nextId).
// Every ID is allocated before any unit is built, and a bad allocator throws.
export function consistToVehicleUnits(
  consist: unknown,
  allocateId: IdSource,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleUnit[] {
  if (typeof allocateId !== 'function') throw new Error('consistToVehicleUnits needs an id allocator.');
  const valid = requireConsist(consist, registry);

  const usedIds = new Set<number>();
  const takeId = (): number => {
    const id = allocateId();
    if (!isPositiveInt(id)) throw new Error('Id allocator must return a positive integer.');
    if (usedIds.has(id)) throw new Error(`Id ${id} is already used.`);
    usedIds.add(id);
    return id;
  };
  const locoId = takeId();
  const wagonIds = valid.wagons.map(() => takeId());

  return [
    {
      id: locoId,
      typeId: valid.loco.typeId,
      condition: valid.loco.condition,
      mileage: 0,
      ageTicks: 0,
      cargo: null,
    },
    ...valid.wagons.map((wagon, index) => ({
      id: wagonIds[index],
      typeId: wagon.typeId,
      condition: wagon.condition,
      mileage: 0,
      ageTicks: 0,
      cargo: wagon.cargo === null ? null : { typeId: wagon.cargo.typeId, amount: wagon.cargo.amount },
    })),
  ];
}

// --- Internal helpers ---

function requireConsist(consist: unknown, registry: VehicleRegistry): TrainConsist {
  const check = validateConsist(consist, registry);
  if (!check.ok) throw new Error(`Invalid train consist: ${check.errors.join(' ')}`);
  return consist as TrainConsist;
}

function locoTypeFor(consist: TrainConsist, registry: VehicleRegistry): TrainLocoVehicleType {
  const type = registry.byId.get(consist.loco.typeId);
  if (!type || !isTrainLocoType(type)) {
    throw new Error(`Invalid train consist: ${consist.loco.typeId} is not a locomotive.`);
  }
  return type;
}

function wagonTypeFor(wagon: ConsistWagon, registry: VehicleRegistry): TrainWagonVehicleType {
  const type = registry.byId.get(wagon.typeId);
  if (!type || !isTrainWagonType(type)) {
    throw new Error(`Invalid train consist: ${wagon.typeId} is not a wagon.`);
  }
  return type;
}

function resolveWagonType(
  wagonTypeId: unknown,
  registry: VehicleRegistry,
  errors: string[],
): RailWagonType | null {
  if (!isNonEmptyString(wagonTypeId)) {
    errors.push('Wagon type ID must be a non-empty string.');
    return null;
  }
  const type = registry.byId.get(wagonTypeId);
  if (!type) {
    errors.push(`Unknown wagon type: ${wagonTypeId}.`);
    return null;
  }
  if (!isTrainWagonType(type)) {
    errors.push(`Type ${wagonTypeId} is not a wagon.`);
    return null;
  }
  return type;
}

interface ActionContext {
  errors: string[];
  registry: VehicleRegistry;
}

function checkContext(options: unknown): ActionContext {
  if (!isRecord(options)) {
    return {
      errors: ['Train wagon changes need options with depotKind rail_depot.'],
      registry: VEHICLE_REGISTRY,
    };
  }
  const errors: string[] = [];
  if (options.depotKind !== CONSIST_DEPOT_KIND) {
    errors.push(`Train wagon changes need a rail depot, not ${describe(options.depotKind)}.`);
  }
  let registry: VehicleRegistry = VEHICLE_REGISTRY;
  if (options.registry !== undefined) {
    if (isRegistryLike(options.registry)) registry = options.registry;
    else errors.push('Consist action registry is not valid.');
  }
  return { errors, registry };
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

function describe(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? String(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function isPositiveInt(v: unknown): v is number {
  return isInt(v) && v > 0;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isCondition(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}
