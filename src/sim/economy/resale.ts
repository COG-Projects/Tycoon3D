// Vehicle resale value for the economy lane. Plain TypeScript, no Three.js.
// Resale is valued per unit from three wear factors:
//   age:      ticks since purchase, fully worn after the age horizon (10 game years).
//   mileage:  tiles traveled, fully worn after the mileage horizon.
//   condition: 1 = like new, 0 = worn out.
// Each factor is clamped to 0..1 and weighted equally. Wear lowers the unit value by at
// most RESALE_RULES.maxWear (75%), so every unit keeps at least 25% of its purchase price.
// A vehicle is worth the sum of its units: trucks, planes and boats have one unit, and a
// train is valued locomotive plus every wagon, each from its own type price and wear.
//
// sellVehicleWithResale wraps FLT-002 sellVehicle with this model, credits the resale value
// through that action and records a vehicle_sale ledger entry (ECO-001). The entry is
// appended without moving cash again, because sellVehicle already credits GameState.money.

import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import {
  FLEET_VEHICLE_REGISTRY,
  sellVehicle,
  type SellVehicleRequest,
  type VehicleActionOptions,
  type VehicleActionResult,
} from '../fleet/actions';
import type { VehicleUnit } from '../fleet/types';
import type { VehicleRegistry } from '../unlocks/registry';
import type { GameState, LedgerEntry } from '../types';
import { LEDGER_NOTE_MAX, recordLedgerEntry } from './ledger';

export interface ResaleRules {
  // Ticks of age that count as full age wear: 10 game years.
  ageDepreciationTicks: number;
  // Tiles of mileage that count as full mileage wear.
  mileageDepreciationTiles: number;
  // Most value a unit can lose to wear, 0..1.
  maxWear: number;
  // Share of the purchase price a unit always keeps: 1 - maxWear.
  minValueFactor: number;
}

export const RESALE_RULES: Readonly<ResaleRules> = {
  ageDepreciationTicks: SETTINGS.ticksPerDay * 365 * 10,
  mileageDepreciationTiles: 10_000,
  maxWear: 0.75,
  minValueFactor: 0.25,
};

// The parts of a vehicle unit that resale reads.
export type ResaleUnitInput = Pick<VehicleUnit, 'typeId' | 'condition' | 'mileage' | 'ageTicks'>;

export interface UnitWear {
  // 0..1 per factor.
  ageWear: number;
  mileageWear: number;
  conditionWear: number;
  // Weighted wear after the max-wear cap, 0..RESALE_RULES.maxWear.
  totalWear: number;
}

export interface UnitResaleBreakdown extends UnitWear {
  typeId: string;
  // Purchase price of this unit's type, in whole dollars.
  purchasePrice: number;
  ageTicks: number;
  mileage: number;
  condition: number;
  // Value of this unit in whole dollars.
  resaleValue: number;
}

export interface VehicleResaleBreakdown {
  units: UnitResaleBreakdown[];
  purchaseTotal: number;
  resaleValue: number;
}

export type ResaleQuote =
  | { ok: true; resale: number; breakdown: VehicleResaleBreakdown }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clamp01(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function isRegistryLike(value: unknown): value is VehicleRegistry {
  if (!isRecord(value)) return false;
  const byId = value.byId;
  return (
    typeof byId === 'object' &&
    byId !== null &&
    typeof (byId as { get?: unknown }).get === 'function'
  );
}

// --- Unit wear and value ---

// Wear factors are rounded to six decimal places so breakdowns read cleanly (0.05, not
// 0.05000000000000001). This changes a unit value by less than a cent.
function roundWear(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
}

// Whole-dollar rounding that treats a float just below .5 (for example 787.4999999999999)
// as the half dollar it stands for.
function roundDollars(value: number): number {
  return Math.round(value + 1e-9);
}

// Wear factors for one unit. Negative or non-finite age and mileage count as no wear;
// non-finite condition counts as worn out. Condition above 1 counts as like new.
export function getUnitWear(
  unit: Pick<ResaleUnitInput, 'condition' | 'mileage' | 'ageTicks'>,
): UnitWear {
  const ageWear = roundWear(clamp01(finiteOrZero(unit.ageTicks) / RESALE_RULES.ageDepreciationTicks));
  const mileageWear = roundWear(
    clamp01(finiteOrZero(unit.mileage) / RESALE_RULES.mileageDepreciationTiles),
  );
  const conditionWear = roundWear(1 - clamp01(unit.condition));
  const rawWear = (RESALE_RULES.maxWear * (ageWear + mileageWear + conditionWear)) / 3;
  const totalWear = roundWear(Math.max(0, Math.min(RESALE_RULES.maxWear, rawWear)));
  return { ageWear, mileageWear, conditionWear, totalWear };
}

// Value of one unit of a known vehicle type, in whole dollars.
// A fresh unit is worth its type purchase price. Wear never lowers it below the floor
// share (25%) of that price, and it never rises above the price.
export function getUnitResaleBreakdown(
  unit: ResaleUnitInput,
  type: VehicleType,
): UnitResaleBreakdown {
  const rawPrice = type.purchaseCost;
  const purchasePrice =
    typeof rawPrice === 'number' && Number.isFinite(rawPrice) && rawPrice > 0
      ? Math.round(rawPrice)
      : 0;
  const wear = getUnitWear(unit);
  const floor = roundDollars(purchasePrice * (1 - RESALE_RULES.maxWear));
  const raw = roundDollars(purchasePrice * (1 - wear.totalWear));
  const resaleValue = Math.min(purchasePrice, Math.max(floor, raw));
  return {
    typeId: type.id,
    purchasePrice,
    ageTicks: finiteOrZero(unit.ageTicks),
    mileage: finiteOrZero(unit.mileage),
    condition: clamp01(unit.condition),
    ...wear,
    resaleValue,
  };
}

export function getUnitResaleValue(unit: ResaleUnitInput, type: VehicleType): number {
  return getUnitResaleBreakdown(unit, type).resaleValue;
}

// --- Vehicle value ---

function resolveUnitType(typeId: string, registry: VehicleRegistry): VehicleType | null {
  return registry.byId.get(typeId) ?? FLEET_VEHICLE_REGISTRY.byId.get(typeId) ?? null;
}

// Value a vehicle without changing anything. Units are valued one by one against their own
// types and rounded to whole dollars before summing. A registry that lacks a unit type falls
// back to FLEET_VEHICLE_REGISTRY; a type no registry knows is an error, never a silent $0.
export function quoteVehicleResale(
  vehicle: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): ResaleQuote {
  if (!isRegistryLike(registry)) {
    return { ok: false, error: 'Resale registry is not valid.' };
  }
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units)) {
    return { ok: false, error: 'Vehicle needs a unit list to value resale.' };
  }
  const units: UnitResaleBreakdown[] = [];
  let purchaseTotal = 0;
  let resaleValue = 0;
  for (let index = 0; index < vehicle.units.length; index++) {
    const raw: unknown = vehicle.units[index];
    if (!isRecord(raw) || typeof raw.typeId !== 'string' || raw.typeId.length === 0) {
      return { ok: false, error: `Vehicle unit ${index} needs a type ID.` };
    }
    const type = resolveUnitType(raw.typeId, registry);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${raw.typeId}.` };
    const breakdown = getUnitResaleBreakdown(
      {
        typeId: raw.typeId,
        condition: typeof raw.condition === 'number' ? raw.condition : 0,
        mileage: typeof raw.mileage === 'number' ? raw.mileage : 0,
        ageTicks: typeof raw.ageTicks === 'number' ? raw.ageTicks : 0,
      },
      type,
    );
    units.push(breakdown);
    purchaseTotal += breakdown.purchasePrice;
    resaleValue += breakdown.resaleValue;
  }
  return { ok: true, resale: resaleValue, breakdown: { units, purchaseTotal, resaleValue } };
}

// Whole-dollar resale value of a vehicle. Throws when a unit type is unknown or the input
// is malformed; use quoteVehicleResale for a result object instead.
export function getVehicleResaleValue(
  vehicle: unknown,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): number {
  const quote = quoteVehicleResale(vehicle, registry);
  if (!quote.ok) throw new Error(quote.error);
  return quote.resale;
}

// --- Selling for resale ---

// FLT-002 sell options without resaleValue: the resale model comes from this module.
export type VehicleSaleOptions = Omit<VehicleActionOptions, 'resaleValue'> & {
  // Ledger note for the sale. Default: "Sold <vehicle name>".
  note?: string;
};

export interface VehicleSaleResult extends VehicleActionResult {
  // vehicle_sale ledger entry recorded for the sale, when resale was above zero.
  ledgerEntry?: LedgerEntry;
}

// Sell a vehicle at a depot of the matching kind. FLT-002 sellVehicle checks the request,
// depot kind, groups and the legacy truck mirror, and credits GameState.money with the resale
// value from this module. One vehicle_sale ledger entry is then appended with the same amount
// and the sold vehicle ID as reference. Failed sales change nothing and add no entry.
export function sellVehicleWithResale(
  state: GameState,
  request: SellVehicleRequest,
  options: VehicleSaleOptions = {},
): VehicleSaleResult {
  const registry = options.registry === undefined ? FLEET_VEHICLE_REGISTRY : options.registry;
  if (!isRegistryLike(registry)) {
    return { ok: false, error: 'Resale registry is not valid.' };
  }
  // Fail before the sale if the ledger cannot take the entry, so money and vehicles never
  // change without the matching ledger line.
  if (!Array.isArray(state.ledger)) {
    return { ok: false, error: 'Game state needs a ledger list to record the sale.' };
  }
  if (!Number.isInteger(state.day) || state.day < 0) {
    return { ok: false, error: 'Game day must be a non-negative integer to record a ledger entry.' };
  }
  if (!Number.isInteger(state.nextId) || state.nextId < 1) {
    return { ok: false, error: 'Game nextId must be a positive integer to record a ledger entry.' };
  }
  if (options.note !== undefined) {
    if (typeof options.note !== 'string') {
      return { ok: false, error: 'Ledger note must be a string.' };
    }
    if (options.note.length > LEDGER_NOTE_MAX) {
      return {
        ok: false,
        error: `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`,
      };
    }
  }

  let result: VehicleActionResult;
  try {
    result = sellVehicle(state, request, {
      registry,
      fleetDepots: options.fleetDepots,
      resaleValue: (vehicle) => getVehicleResaleValue(vehicle, registry),
    });
  } catch (error) {
    // A unit type no registry knows is reported as a failed sale before anything changes.
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (!result.ok) return result;

  const resale = result.resale ?? 0;
  if (resale <= 0) return result;
  const sold = result.vehicle;
  const rawNote = options.note ?? (sold ? `Sold ${sold.name}` : 'Vehicle sale');
  const ledgerEntry = recordLedgerEntry(state, {
    category: 'vehicle_sale',
    amount: resale,
    refId: sold ? sold.id : null,
    note: rawNote.slice(0, LEDGER_NOTE_MAX),
  });
  return { ...result, ledgerEntry };
}
