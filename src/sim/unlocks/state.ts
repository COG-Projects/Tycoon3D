import type { VehicleClass, VehicleEra, VehicleType } from '../../data/vehicles/types';
import type { UnlockState } from '../fleet/types';
import {
  VEHICLE_REGISTRY,
  computeUnlockProgress,
  createUnlockState,
  type UnlockProgress,
  type VehicleRegistry,
} from './registry';

// Pure unlock state helpers and selectors. Every operation returns a new UnlockState and
// never changes its input. Selectors read state and return plain objects.

// Deep copy of an unlock state. Lists and milestones are independent objects.
export function cloneUnlockState(state: UnlockState): UnlockState {
  const milestones: Record<string, number> = {};
  for (const key of Object.keys(state.milestones)) {
    milestones[key] = state.milestones[key];
  }
  return {
    unlockedTypeIds: [...state.unlockedTypeIds],
    milestones,
    completedContracts: [...state.completedContracts],
  };
}

// Fresh empty unlock state.
export function emptyUnlockState(): UnlockState {
  return createUnlockState();
}

function requireId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value;
}

function requireNonNegativeNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${label} must be a non-negative finite number.`);
  }
  return value;
}

function readMilestone(state: UnlockState, stat: string): number {
  const raw = state.milestones[stat];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
}

// Set one milestone counter to an exact non-negative value.
export function setMilestone(state: UnlockState, stat: string, value: number): UnlockState {
  const key = requireId(stat, 'Milestone stat');
  const next = requireNonNegativeNumber(value, `Milestone ${key}`);
  const copy = cloneUnlockState(state);
  copy.milestones[key] = next;
  return copy;
}

// Add a finite amount to one milestone counter. The result never drops below 0.
export function advanceMilestone(state: UnlockState, stat: string, delta: number): UnlockState {
  const key = requireId(stat, 'Milestone stat');
  if (typeof delta !== 'number' || !Number.isFinite(delta)) {
    throw new Error(`Milestone delta for ${key} must be a finite number.`);
  }
  const copy = cloneUnlockState(state);
  copy.milestones[key] = Math.max(0, readMilestone(state, key) + delta);
  return copy;
}

// Merge a counters record into the milestones. Each counter keeps the larger value.
// Invalid keys or values (empty, non-finite, negative) are ignored.
export function mergeMilestones(
  state: UnlockState,
  counters: Readonly<Record<string, number>>,
): UnlockState {
  const copy = cloneUnlockState(state);
  for (const key of Object.keys(counters)) {
    if (key.trim().length === 0) continue;
    const incoming = counters[key];
    if (typeof incoming !== 'number' || !Number.isFinite(incoming) || incoming < 0) continue;
    const current = readMilestone(state, key);
    copy.milestones[key] = incoming > current ? incoming : current;
  }
  return copy;
}

// Grant one vehicle type ID ahead of its normal unlock rule. Already granted IDs stay once.
export function grantVehicleType(state: UnlockState, typeId: string): UnlockState {
  const id = requireId(typeId, 'Vehicle type ID');
  const copy = cloneUnlockState(state);
  if (!copy.unlockedTypeIds.includes(id)) copy.unlockedTypeIds.push(id);
  return copy;
}

// Mark one contract complete. Already completed IDs stay once.
export function completeContract(state: UnlockState, contractId: string): UnlockState {
  const id = requireId(contractId, 'Contract ID');
  const copy = cloneUnlockState(state);
  if (!copy.completedContracts.includes(id)) copy.completedContracts.push(id);
  return copy;
}

export interface VehicleUnlockOption {
  typeId: string;
  name: string;
  transport: VehicleType['transport'];
  vehicleClass: VehicleClass;
  era: VehicleEra;
  unlocked: boolean;
  via: UnlockProgress['via'];
  remainingNeeds: string[];
  progress: UnlockProgress;
}

export interface VehicleUnlockListing {
  total: number;
  unlockedCount: number;
  lockedCount: number;
  available: VehicleUnlockOption[];
  locked: VehicleUnlockOption[];
}

function toOption(type: VehicleType, progress: UnlockProgress): VehicleUnlockOption {
  return {
    typeId: type.id,
    name: type.name,
    transport: type.transport,
    vehicleClass: type.vehicleClass,
    era: type.era,
    unlocked: progress.unlocked,
    via: progress.via,
    remainingNeeds: [...progress.remainingNeeds],
    progress,
  };
}

// All vehicle types in registry order, each with its unlock progress for the state and year.
export function listVehicleUnlockOptions(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleUnlockOption[] {
  return registry.types.map((type) => toOption(type, computeUnlockProgress(type, state, year)));
}

// Vehicle types the player can buy now, in registry order.
export function listAvailableVehicleUnlocks(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleUnlockOption[] {
  return listVehicleUnlockOptions(state, year, registry).filter((option) => option.unlocked);
}

// Vehicle types that are still locked, each with exact remaining needs, in registry order.
export function listLockedVehicleUnlocks(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleUnlockOption[] {
  return listVehicleUnlockOptions(state, year, registry).filter((option) => !option.unlocked);
}

// One read of available and locked vehicles with counts and progress for UI lists.
export function summarizeVehicleUnlocks(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleUnlockListing {
  const options = listVehicleUnlockOptions(state, year, registry);
  const available = options.filter((option) => option.unlocked);
  const locked = options.filter((option) => !option.unlocked);
  return {
    total: options.length,
    unlockedCount: available.length,
    lockedCount: locked.length,
    available,
    locked,
  };
}
