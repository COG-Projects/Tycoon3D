import type { UnlockMilestoneStat, VehicleType } from '../../data/vehicles/types';
import type { UnlockState } from '../fleet/types';
import {
  VEHICLE_REGISTRY,
  getVehicleType,
  type MilestoneProgress,
  type UnlockProgress,
  type VehicleRegistry,
} from './registry';

// Deterministic unlock rules for year, milestone and contract conditions.
// Pure functions: they read UnlockState and never change it.
// A starter type is always available. Otherwise a type unlocks when the year and all milestones
// are met, when a listed grant ID is present, or when the named contract is completed.
// A contract with no milestones is contract-only: the year is the model's intro year and
// does not unlock the type; only the completed contract does.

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

function yearLabel(requiredYear: number, remaining: number): string {
  return `Reach year ${requiredYear} (${remaining} ${remaining === 1 ? 'year' : 'years'} to go)`;
}

function milestoneLabel(progress: MilestoneProgress): string {
  return `${STAT_LABELS[progress.stat]}: ${progress.current}/${progress.atLeast} (${progress.remaining} more needed)`;
}

// Evaluate one vehicle type's unlock rule against a state and game year.
export function evaluateUnlock(type: VehicleType, state: UnlockState, year: number): UnlockProgress {
  const rule = type.unlock;
  const currentYear = Number.isFinite(year) ? Math.floor(year) : 0;
  const requiredYear = rule.year;
  const yearMet = requiredYear === null || currentYear >= requiredYear;
  const yearRemaining = requiredYear === null || yearMet ? 0 : requiredYear - currentYear;

  const milestones: MilestoneProgress[] = rule.milestones.map((milestone) => {
    const raw = state.milestones[milestone.stat];
    const current = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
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
export function getVehicleUnlockProgress(
  typeId: string,
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): UnlockProgress {
  return evaluateUnlock(getVehicleType(typeId, registry), state, year);
}

// Exact remaining requirement lines for one vehicle type. Empty when unlocked.
export function getRemainingUnlockNeeds(
  typeId: string,
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): string[] {
  return [...getVehicleUnlockProgress(typeId, state, year, registry).remainingNeeds];
}

// All types the player can buy right now, in registry order.
export function getUnlockedVehicleTypes(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): VehicleType[] {
  return registry.types.filter((type) => evaluateUnlock(type, state, year).unlocked);
}

export interface LockedVehicleInfo {
  typeId: string;
  name: string;
  remainingNeeds: string[];
  progress: UnlockProgress;
}

// Every locked type with its exact remaining needs, in registry order.
export function getLockedVehicleNeeds(
  state: UnlockState,
  year: number,
  registry: VehicleRegistry = VEHICLE_REGISTRY,
): LockedVehicleInfo[] {
  const locked: LockedVehicleInfo[] = [];
  for (const type of registry.types) {
    const progress = evaluateUnlock(type, state, year);
    if (progress.unlocked) continue;
    locked.push({
      typeId: type.id,
      name: type.name,
      remainingNeeds: [...progress.remainingNeeds],
      progress,
    });
  }
  return locked;
}
