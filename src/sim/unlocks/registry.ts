import { BASE_VEHICLE_TYPES } from '../../data/vehicles/base';
import {
  AIRPORT_CLASSES,
  BOAT_CLASSES,
  CARGO_CLASSES,
  HILL_RATINGS,
  PLANE_CLASSES,
  SHIP_DRAFTS,
  TRAIN_CLASSES,
  TRUCK_CLASSES,
  UNLOCK_MILESTONE_STATS,
  VEHICLE_ERAS,
  WAGON_CLASSES,
} from '../../data/vehicles/types';
import type {
  BoatVehicleType,
  CargoClass,
  PlaneVehicleType,
  TrainLocoVehicleType,
  TrainWagonVehicleType,
  TransportKind,
  TruckVehicleType,
  UnlockMilestoneStat,
  VehicleClass,
  VehicleEra,
  VehicleType,
} from '../../data/vehicles/types';
import type { UnlockState } from '../fleet/types';

// Pure registry and unlock selectors for all vehicle types. They never change state.

export interface VehicleRegistry {
  readonly types: readonly VehicleType[];
  readonly byId: ReadonlyMap<string, VehicleType>;
  readonly transports: readonly TransportKind[];
  readonly classes: readonly VehicleClass[];
  readonly eras: readonly VehicleEra[];
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}

function isNonNegativeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isColor(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffff;
}

function includes<T extends string | number>(list: readonly T[], v: unknown): v is T {
  if (typeof v !== 'string' && typeof v !== 'number') return false;
  return (list as readonly (string | number)[]).includes(v);
}

function validateCargoClasses(type: VehicleType, classes: readonly CargoClass[]): void {
  assert(Array.isArray(classes) && classes.length > 0, `${type.id}: needs at least one cargo class`);
  const seen = new Set<string>();
  for (const cls of classes) {
    assert(includes(CARGO_CLASSES, cls), `${type.id}: unknown cargo class ${String(cls)}`);
    assert(!seen.has(cls), `${type.id}: duplicate cargo class ${cls}`);
    seen.add(cls);
  }
}

function validateColors(type: VehicleType, primary: number, secondary: number): void {
  assert(isColor(primary), `${type.id}: primary color is not a valid 24-bit RGB number`);
  assert(isColor(secondary), `${type.id}: secondary color is not a valid 24-bit RGB number`);
}

function validateUnlock(type: VehicleType): void {
  const unlock = type.unlock;
  assert(unlock !== null && typeof unlock === 'object', `${type.id}: unlock rule is missing`);
  assert(typeof unlock.starter === 'boolean', `${type.id}: unlock.starter must be a boolean`);
  assert(
    unlock.year === null || (Number.isInteger(unlock.year) && unlock.year >= type.introYear),
    `${type.id}: unlock.year must be null or an integer year at or after introYear`,
  );
  assert(Array.isArray(unlock.milestones), `${type.id}: unlock.milestones must be a list`);
  const seen = new Set<string>();
  for (const milestone of unlock.milestones) {
    assert(
      includes(UNLOCK_MILESTONE_STATS, milestone.stat),
      `${type.id}: unknown milestone stat ${String(milestone.stat)}`,
    );
    assert(
      isFiniteNumber(milestone.atLeast) && milestone.atLeast > 0,
      `${type.id}: milestone ${milestone.stat} needs a positive target`,
    );
    assert(!seen.has(milestone.stat), `${type.id}: duplicate milestone stat ${milestone.stat}`);
    seen.add(milestone.stat);
  }
  assert(
    unlock.contract === null ||
      (typeof unlock.contract === 'string' && unlock.contract.trim().length > 0),
    `${type.id}: unlock.contract must be null or a non-empty id`,
  );
  if (unlock.starter) {
    assert(
      unlock.year === null && unlock.milestones.length === 0 && unlock.contract === null,
      `${type.id}: starter type cannot also have unlock conditions`,
    );
  } else {
    assert(
      unlock.year !== null || unlock.milestones.length > 0 || unlock.contract !== null,
      `${type.id}: non-starter type needs a year, milestone or contract unlock`,
    );
  }
}

function validateVehicleType(type: VehicleType): void {
  assert(type !== null && typeof type === 'object', 'Vehicle type must be an object');
  assert(typeof type.id === 'string' && type.id.trim().length > 0, 'Vehicle type needs an id');
  assert(typeof type.name === 'string' && type.name.trim().length > 0, `${type.id}: name is empty`);
  assert(
    typeof type.description === 'string' && type.description.trim().length > 0,
    `${type.id}: description is empty`,
  );
  assert(includes(VEHICLE_ERAS, type.era), `${type.id}: era must be 1, 2, 3 or 4`);
  assert(isPositiveInt(type.introYear), `${type.id}: introYear must be a positive integer`);
  assert(isPositiveInt(type.purchaseCost), `${type.id}: purchaseCost must be a positive integer`);
  assert(
    isFiniteNumber(type.runningCostPerDay) && type.runningCostPerDay > 0,
    `${type.id}: runningCostPerDay must be greater than 0`,
  );
  assert(
    isFiniteNumber(type.reliability) && type.reliability > 0 && type.reliability <= 1,
    `${type.id}: reliability must be in (0, 1]`,
  );
  validateUnlock(type);

  switch (type.transport) {
    case 'truck': {
      const truck: TruckVehicleType = type;
      assert(includes(TRUCK_CLASSES, truck.vehicleClass), `${type.id}: unknown truck class`);
      assert(isPositiveInt(truck.capacity), `${type.id}: capacity must be a positive integer`);
      assert(
        isFiniteNumber(truck.speedTilesPerSec) && truck.speedTilesPerSec > 0,
        `${type.id}: speedTilesPerSec must be greater than 0`,
      );
      assert(includes(HILL_RATINGS, truck.hill), `${type.id}: hill must be 1 to 5`);
      validateCargoClasses(truck, truck.cargoClasses);
      validateColors(truck, truck.cabColor, truck.boxColor);
      break;
    }
    case 'train': {
      if (type.role === 'loco') {
        const loco: TrainLocoVehicleType = type;
        assert(includes(TRAIN_CLASSES, loco.vehicleClass), `${type.id}: unknown train class`);
        assert(isFiniteNumber(loco.maxSpeed) && loco.maxSpeed > 0, `${type.id}: maxSpeed must be greater than 0`);
        assert(includes(HILL_RATINGS, loco.hill), `${type.id}: hill must be 1 to 5`);
        assert(isNonNegativeInt(loco.pullFree), `${type.id}: pullFree must be a non-negative integer`);
        assert(isPositiveInt(loco.maxWagons), `${type.id}: maxWagons must be a positive integer`);
        assert(loco.pullFree <= loco.maxWagons, `${type.id}: pullFree cannot be more than maxWagons`);
        validateColors(loco, loco.primaryColor, loco.secondaryColor);
      } else {
        assert(type.role === 'wagon', `${type.id}: train role must be loco or wagon`);
        const wagon: TrainWagonVehicleType = type;
        assert(includes(WAGON_CLASSES, wagon.vehicleClass), `${type.id}: unknown wagon class`);
        assert(isPositiveInt(wagon.capacity), `${type.id}: capacity must be a positive integer`);
        assert(isFiniteNumber(wagon.speedLimit) && wagon.speedLimit > 0, `${type.id}: speedLimit must be greater than 0`);
        validateCargoClasses(wagon, wagon.cargoClasses);
        validateColors(wagon, wagon.primaryColor, wagon.secondaryColor);
      }
      break;
    }
    case 'plane': {
      const plane: PlaneVehicleType = type;
      assert(includes(PLANE_CLASSES, plane.vehicleClass), `${type.id}: unknown plane class`);
      assert(isPositiveInt(plane.capacity), `${type.id}: capacity must be a positive integer`);
      assert(isFiniteNumber(plane.speedTilesPerSec) && plane.speedTilesPerSec > 0, `${type.id}: speedTilesPerSec must be greater than 0`);
      assert(isPositiveInt(plane.range), `${type.id}: range must be a positive integer`);
      assert(includes(AIRPORT_CLASSES, plane.minAirport), `${type.id}: unknown minimum airport class`);
      validateCargoClasses(plane, plane.cargoClasses);
      validateColors(plane, plane.primaryColor, plane.secondaryColor);
      break;
    }
    case 'boat': {
      const boat: BoatVehicleType = type;
      assert(includes(BOAT_CLASSES, boat.vehicleClass), `${type.id}: unknown boat class`);
      assert(isPositiveInt(boat.capacity), `${type.id}: capacity must be a positive integer`);
      assert(isFiniteNumber(boat.speedTilesPerSec) && boat.speedTilesPerSec > 0, `${type.id}: speedTilesPerSec must be greater than 0`);
      assert(includes(SHIP_DRAFTS, boat.draft), `${type.id}: draft must be 0, 1 or 2`);
      validateCargoClasses(boat, boat.cargoClasses);
      validateColors(boat, boat.primaryColor, boat.secondaryColor);
      break;
    }
    default: {
      const raw = type as unknown as { id?: unknown; transport?: unknown };
      assert(false, `${String(raw.id)}: unknown transport kind ${String(raw.transport)}`);
    }
  }
}

// Build a validated registry from a list of vehicle types. Throws on the first invalid or duplicate entry.
export function createVehicleRegistry(types: readonly VehicleType[]): VehicleRegistry {
  assert(Array.isArray(types), 'Vehicle registry needs a list of vehicle types');
  const byId = new Map<string, VehicleType>();
  const transports: TransportKind[] = [];
  const classes: VehicleClass[] = [];
  const eras: VehicleEra[] = [];
  for (const type of types) {
    validateVehicleType(type);
    assert(!byId.has(type.id), `Duplicate vehicle type id: ${type.id}`);
    byId.set(type.id, type);
    if (!transports.includes(type.transport)) transports.push(type.transport);
    if (!classes.includes(type.vehicleClass)) classes.push(type.vehicleClass);
    if (!eras.includes(type.era)) eras.push(type.era);
  }
  eras.sort((a, b) => a - b);
  return { types: [...types], byId, transports, classes, eras };
}

// Registry built from the starter data in src/data/vehicles/base.ts.
export const VEHICLE_REGISTRY: VehicleRegistry = createVehicleRegistry(BASE_VEHICLE_TYPES);

export function getVehicleType(id: string, registry: VehicleRegistry = VEHICLE_REGISTRY): VehicleType {
  const type = registry.byId.get(id);
  if (!type) throw new Error(`Unknown vehicle type: ${id}`);
  return type;
}

// Empty unlock state that matches src/sim/fleet/types.ts UnlockState.
export function createUnlockState(): UnlockState {
  return { unlockedTypeIds: [], milestones: {}, completedContracts: [] };
}

export interface MilestoneProgress {
  stat: UnlockMilestoneStat;
  atLeast: number;
  current: number;
  remaining: number;
  met: boolean;
}

export interface UnlockProgress {
  typeId: string;
  unlocked: boolean;
  // How the type is unlocked: starter, unlockedTypeIds grant, year/milestones, or contract.
  via: 'starter' | 'granted' | 'requirements' | 'contract' | null;
  starter: boolean;
  // True when the year and all milestone requirements are met (ignoring the contract path).
  requirementsMet: boolean;
  year: {
    required: number | null;
    current: number;
    met: boolean;
    remaining: number;
  };
  milestones: MilestoneProgress[];
  contract: {
    id: string | null;
    completed: boolean;
  };
  // Short text lines for locked cards. Empty when the type is unlocked.
  remainingNeeds: string[];
}

const STAT_LABELS: Readonly<Record<UnlockMilestoneStat, string>> = {
  deliveries: 'deliveries',
  routes: 'routes',
  vehiclesOwned: 'vehicles owned',
  companyValue: 'company value',
  'ownedByTransport.truck': 'trucks owned',
  'ownedByTransport.train': 'trains owned',
  'ownedByTransport.plane': 'planes owned',
  'ownedByTransport.boat': 'ships owned',
  'unitsByCargoClass.general': 'general cargo units',
  'unitsByCargoClass.bulk': 'bulk cargo units',
  'unitsByCargoClass.liquid': 'liquid cargo units',
  'unitsByCargoClass.chilled': 'chilled cargo units',
  'unitsByCargoClass.heavy': 'heavy cargo units',
  'unitsByCargoClass.mail': 'mail cargo units',
};

function milestoneValue(state: UnlockState, stat: UnlockMilestoneStat): number {
  const value = state.milestones[stat];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function yearLabel(year: number, remaining: number): string {
  return `Reach year ${year} (${remaining} ${remaining === 1 ? 'year' : 'years'} to go)`;
}

function milestoneLabel(progress: MilestoneProgress): string {
  return `${STAT_LABELS[progress.stat]}: ${progress.current}/${progress.atLeast} (${progress.remaining} more needed)`;
}

// Compute unlock progress for one type. Pure: reads state and returns a new object.
export function computeUnlockProgress(type: VehicleType, state: UnlockState, year: number): UnlockProgress {
  const rule = type.unlock;
  const currentYear = Number.isFinite(year) ? Math.floor(year) : 0;
  const requiredYear = rule.year;
  const yearMet = requiredYear === null || currentYear >= requiredYear;
  const yearRemaining = requiredYear === null || yearMet ? 0 : requiredYear - currentYear;

  const milestones: MilestoneProgress[] = rule.milestones.map((milestone) => {
    const current = milestoneValue(state, milestone.stat);
    const met = current >= milestone.atLeast;
    return {
      stat: milestone.stat,
      atLeast: milestone.atLeast,
      current,
      remaining: met ? 0 : milestone.atLeast - current,
      met,
    };
  });

  // A contract with no milestones is contract-only: its year is the model's intro year,
  // not an unlock path, so only the contract can open it (VEH-020).
  const contractId = rule.contract;
  const contractOnly = contractId !== null && milestones.length === 0;
  const hasRequirements = !contractOnly && (requiredYear !== null || milestones.length > 0);
  const requirementsMet = hasRequirements && yearMet && milestones.every((m) => m.met);
  const contractDone = contractId !== null && state.completedContracts.includes(contractId);
  const granted = state.unlockedTypeIds.includes(type.id);

  let unlocked = false;
  let via: UnlockProgress['via'] = null;
  if (rule.starter) {
    unlocked = true;
    via = 'starter';
  } else if (granted) {
    unlocked = true;
    via = 'granted';
  } else if (requirementsMet) {
    unlocked = true;
    via = 'requirements';
  } else if (contractDone) {
    unlocked = true;
    via = 'contract';
  }

  const remainingNeeds: string[] = [];
  if (!unlocked) {
    if (contractOnly) {
      remainingNeeds.push(`or complete contract ${contractId}`);
    } else {
      if (!yearMet && requiredYear !== null) remainingNeeds.push(yearLabel(requiredYear, yearRemaining));
      for (const progress of milestones) {
        if (!progress.met) remainingNeeds.push(milestoneLabel(progress));
      }
      if (contractId !== null && !contractDone) remainingNeeds.push(`or complete contract ${contractId}`);
    }
  }

  return {
    typeId: type.id,
    unlocked,
    via,
    starter: rule.starter,
    requirementsMet,
    year: {
      required: requiredYear,
      current: currentYear,
      met: yearMet,
      remaining: yearRemaining,
    },
    milestones,
    contract: { id: contractId, completed: contractDone },
    remainingNeeds,
  };
}

// Unlock progress looked up by type ID in a registry.
export function getUnlockProgress(
  typeId: string,
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): UnlockProgress {
  return computeUnlockProgress(getVehicleType(typeId, registry), state, year);
}

export function isVehicleAvailable(type: VehicleType, state: UnlockState, year: number): boolean {
  return computeUnlockProgress(type, state, year).unlocked;
}

export function isVehicleTypeAvailable(
  typeId: string,
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): boolean {
  return computeUnlockProgress(getVehicleType(typeId, registry), state, year).unlocked;
}

// All types the player can buy right now.
export function getAvailableVehicles(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleType[] {
  return registry.types.filter((type) => isVehicleAvailable(type, state, year));
}

// All types that are still locked, each with its own unlock conditions.
export function getLockedVehicles(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleType[] {
  return registry.types.filter((type) => !isVehicleAvailable(type, state, year));
}

export interface VehicleFilter {
  transport?: TransportKind;
  vehicleClass?: VehicleClass;
  era?: VehicleEra;
  // 'available' and 'locked' need an unlock state.
  availability?: 'all' | 'available' | 'locked';
}

// Filter vehicle types by transport, class, era and availability. Pure selector.
export function listVehicles(
  filter: VehicleFilter = {},
  state: UnlockState | null = null,
  year = 0,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleType[] {
  const availability = filter.availability ?? 'all';
  if (availability !== 'all') {
    assert(state !== null, `listVehicles: availability "${availability}" needs an unlock state`);
  }
  return registry.types.filter((type) => {
    if (filter.transport !== undefined && type.transport !== filter.transport) return false;
    if (filter.vehicleClass !== undefined && type.vehicleClass !== filter.vehicleClass) return false;
    if (filter.era !== undefined && type.era !== filter.era) return false;
    if (availability === 'available') return isVehicleAvailable(type, state as UnlockState, year);
    if (availability === 'locked') return !isVehicleAvailable(type, state as UnlockState, year);
    return true;
  });
}
