// Auto-replace and maintain-count for every transport kind. Plain TypeScript, no Three.js.
// Rules follow the FLT-015 fleet design section 10.3 and the section 12 amendment for FLT-009:
//
// - An auto-replace rule watches vehicles of one transport (trucks, trains, planes or boats) or
//   one named vehicle. It triggers by:
//   * age: the oldest unit has at least minAgeTicks,
//   * condition: the weakest unit has condition at most maxCondition,
//   * reliability: the weakest unit's effective reliability is at most maxReliability,
//   * era: the lead type's era is at most maxEra (the target must be a newer era).
// - The rule names a chosen target:
//   * vehicle: a truck, plane or boat type; the old vehicle is sold and a new one is bought,
//   * consist: a whole train (new locomotive and wagon recipe) bought new and the old train sold,
//   * loco: the train keeps its wagons and replaces only its locomotive,
//   * wagons: the train keeps its locomotive and replaces its whole wagon set,
//   * wagon: the train replaces one wagon by index, or every wagon of one source type.
// - Whole vehicle replacement (vehicle and consist scopes) uses the FLT-002 buy and ECO-004
//   resale-with-sale actions at a depot of the matching kind. The new vehicle keeps the old
//   name, route, group and order index, so its route assignment is preserved. The buy must be
//   covered by current cash; the old vehicle resale is credited by the sale.
// - Train unit replacement (loco, wagons and wagon scopes) swaps units inside the same vehicle,
//   so route, group, order index and tile stay untouched. Cost is the full new unit price;
//   resale is the ECO-004 value of each replaced old unit (trade-in counts toward the cost).
//   New units start at condition 1, zero mileage and zero age.
// - Every automated buy is a vehicle_purchase ledger entry and every sale or trade-in is a
//   vehicle_sale ledger entry (ECO-001), with cash and ledger kept in balance.
// - Refused replacements change nothing: wrong or unknown depot, no free depot bay for a new
//   vehicle, short cash, unknown vehicle, in-transit or busy vehicle, vehicle in service or
//   sold, carried cargo, bad trigger/target/note/state, and the legacy single-truck mirror.
// - Maintain-count keeps up to N vehicles of a template on a route. When vehicles are missing,
//   it buys one at the rule depot while cash allows and a free bay exists, with a route group
//   joined by the normal buy action and a vehicle_purchase ledger entry.
//
// State shape: the rule book lives in the optional extra root field `autoReplace` as
// { rules: AutoReplaceRule[], maintain: MaintainCountRule[] }. Rule IDs come from
// GameState.nextId. Save v8/v9 validation preserves extra root fields, so the book round-trips
// through JSON saves and Simulation.loadState today. validateAutoReplace checks the book.

import { getOrientation, isOrientation } from '../../data/orientation';
import type { VehicleEra, VehicleType } from '../../data/vehicles/types';
import { isTrainLocoType, isTrainWagonType } from '../../data/vehicles/types';
import { LEDGER_NOTE_MAX, recordLedgerEntry } from '../economy/ledger';
import {
  getUnitResaleValue,
  getVehicleResaleValue,
  quoteVehicleResale,
  sellVehicleWithResale,
} from '../economy/resale';
import type { GameState, LedgerEntry, TileCoord } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import {
  FLEET_VEHICLE_REGISTRY,
  buyVehicle,
  checkBuyVehicle,
  checkSellVehicle,
  type BuyVehicleRequest,
} from './actions';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import { getVehicleReliability } from './service';
import { findTruckMirror, syncFleetFromTruck } from './state';
import {
  isDepotKind,
  isTransportKind,
  type Depot,
  type DepotKind,
  type TransportKind,
  type VehicleState,
} from './types';

export const AUTO_REPLACE_RULES = {
  // Most auto-replace rules and most maintain-count rules a company can keep.
  maxRulesPerCompany: 100,
  // Largest maintain-count target.
  maxMaintainCount: 50,
  // Default free-bay limit used by automated buys at one depot.
  defaultDepotBays: 8,
} as const;

export interface AutoReplaceOptions {
  // Vehicle type registry. Default: FLEET_VEHICLE_REGISTRY (trucks and rail).
  registry?: VehicleRegistry;
  // Extra depots with kinds for rail depots, hangars and boatyards. Legacy GameState.depots
  // entries are always road depots. When an ID is in both lists, this list wins.
  fleetDepots?: readonly Depot[];
  // Free-bay limit per depot for automated buys. Default: AUTO_REPLACE_RULES.defaultDepotBays.
  depotBays?: number;
}

// --- Triggers ---

export type AutoReplaceTrigger =
  | { kind: 'age'; minAgeTicks: number }
  | { kind: 'condition'; maxCondition: number }
  | { kind: 'reliability'; maxReliability: number }
  | { kind: 'era'; maxEra: VehicleEra };

// --- Targets ---

export const AUTO_REPLACE_SCOPES = ['vehicle', 'loco', 'consist', 'wagons', 'wagon'] as const;
export type AutoReplaceScope = (typeof AUTO_REPLACE_SCOPES)[number];

export type AutoReplaceTarget =
  | { scope: 'vehicle'; typeId: string }
  | { scope: 'loco'; typeId: string }
  | { scope: 'consist'; typeId: string; wagonTypeIds: string[] }
  | { scope: 'wagons'; wagonTypeIds: string[] }
  | { scope: 'wagon'; typeId: string; wagonIndex: number }
  | { scope: 'wagon'; typeId: string; fromTypeId: string };

// --- Rules and rule book ---

export interface AutoReplaceRuleInput {
  // Vehicle the rule watches, or missing/null for every vehicle of the transport.
  vehicleId?: number | null;
  transport: TransportKind;
  trigger: AutoReplaceTrigger;
  target: AutoReplaceTarget;
  depotId: number;
}

export interface AutoReplaceRule {
  id: number;
  vehicleId: number | null;
  transport: TransportKind;
  trigger: AutoReplaceTrigger;
  target: AutoReplaceTarget;
  depotId: number;
}

export interface MaintainCountRuleInput {
  routeId: number;
  transport: TransportKind;
  // Template lead type: truck type, locomotive, aircraft or ship.
  typeId: string;
  // Train template wagons in order. Empty for other transports.
  wagonTypeIds?: string[];
  // Vehicles of the template to keep on the route.
  count: number;
  depotId: number;
}

export interface MaintainCountRule {
  id: number;
  routeId: number;
  transport: TransportKind;
  typeId: string;
  wagonTypeIds: string[];
  count: number;
  depotId: number;
}

export interface AutoReplaceBook {
  rules: AutoReplaceRule[];
  maintain: MaintainCountRule[];
}

type AutoReplaceHolder = GameState & { autoReplace?: unknown };

// --- Results ---

export interface AutoReplaceRuleResult {
  ok: boolean;
  error?: string;
  rule?: AutoReplaceRule;
}

export interface MaintainCountRuleResult {
  ok: boolean;
  error?: string;
  rule?: MaintainCountRule;
}

export interface TriggerEvaluation {
  due: boolean;
  // Measured value: oldest unit age ticks, weakest unit condition, vehicle reliability or
  // lead type era. Null only when the vehicle has no usable units.
  value: number | null;
}

export interface AutoReplaceChange {
  unitIndex: number;
  unitId: number;
  fromTypeId: string;
  toTypeId: string;
  // Full purchase price of the new unit.
  cost: number;
  // ECO-004 resale value of the old unit.
  resale: number;
}

export interface AutoReplaceQuote {
  vehicleId: number;
  depotId: number;
  transport: TransportKind;
  scope: AutoReplaceScope;
  // Whole vehicle: purchase price of the new vehicle. Unit scopes: sum of new unit prices.
  cost: number;
  // Whole vehicle: resale value of the old vehicle. Unit scopes: sum of old unit resales.
  resale: number;
  netCost: number;
  // Lead target type. Null for the wagons scope, which has no lead type.
  targetTypeId: string | null;
  // Wagon recipe for consist and wagons scopes. Empty otherwise.
  wagonTypeIds: string[];
  // Units that change in place (loco, wagons and wagon scopes). Empty for whole vehicles.
  changes: AutoReplaceChange[];
  // True when the vehicle is replaced by a new vehicle ID; false for in-place unit swaps.
  replacesVehicle: boolean;
}

export interface ReplaceVehicleRequest {
  vehicleId: number;
  depotId: number;
  target: AutoReplaceTarget;
  // Optional ledger note for the purchase and sale entries.
  note?: string;
}

export interface AutoReplaceActionResult {
  ok: boolean;
  error?: string;
  quote?: AutoReplaceQuote;
  // New vehicle for whole replacement; the updated vehicle for unit scopes.
  vehicle?: VehicleState;
  // Old vehicle removed by whole replacement.
  soldVehicle?: VehicleState;
  cost?: number;
  resale?: number;
  netCost?: number;
  entries?: LedgerEntry[];
}

export interface AutoReplaceOutcome {
  ruleId: number;
  vehicleId: number;
  replaced: boolean;
  resultVehicleId?: number;
  scope?: AutoReplaceScope;
  cost?: number;
  resale?: number;
  error?: string;
}

export type AutoReplaceRunResult =
  | {
      ok: true;
      results: AutoReplaceOutcome[];
      replaced: number;
      failed: number;
      totalCost: number;
      totalResale: number;
    }
  | { ok: false; error: string };

export interface MaintainCountOutcome {
  ruleId: number;
  routeId: number;
  bought: boolean;
  vehicleId?: number;
  cost?: number;
  error?: string;
}

export type MaintainCountRunResult =
  | {
      ok: true;
      results: MaintainCountOutcome[];
      bought: number;
      failed: number;
      totalCost: number;
    }
  | { ok: false; error: string };

// --- Internal types ---

interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  entry: TileCoord;
  tiles: TileCoord[];
}

interface ResolvedOptions {
  registry: VehicleRegistry;
  fleetDepots: readonly Depot[] | undefined;
  bays: number;
}

interface ParsedTarget {
  target: AutoReplaceTarget;
  leadType: VehicleType | null;
  wagonTypes: VehicleType[];
}

interface ReplaceFailure {
  ok: false;
  error: string;
  cost?: number;
  resale?: number;
  netCost?: number;
}

interface ReplacePlan {
  ok: true;
  quote: AutoReplaceQuote;
  vehicle: VehicleState;
  depot: ResolvedDepot;
  note: string | undefined;
  // Whole vehicle replacement fields.
  buyRequest?: BuyVehicleRequest;
  // Train unit replacement fields.
  changes: AutoReplaceChange[];
}

function fail(error: string, extra?: { cost?: number; resale?: number; netCost?: number }): ReplaceFailure {
  const failure: ReplaceFailure = { ok: false, error };
  if (extra?.cost !== undefined) failure.cost = extra.cost;
  if (extra?.resale !== undefined) failure.resale = extra.resale;
  if (extra?.netCost !== undefined) failure.netCost = extra.netCost;
  return failure;
}

// --- Small guards ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isAutoReplaceScope(value: unknown): value is AutoReplaceScope {
  return typeof value === 'string' && (AUTO_REPLACE_SCOPES as readonly string[]).includes(value);
}

function clamp01(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function round6(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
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

// --- Option resolution ---

function resolveOptions(options: AutoReplaceOptions): { ok: true; opts: ResolvedOptions } | ReplaceFailure {
  if (!isRecord(options)) return fail('Auto-replace options must be an object.');
  let registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY;
  if (options.registry !== undefined) {
    if (!isRegistryLike(options.registry)) return fail('Auto-replace registry is not valid.');
    registry = options.registry;
  }
  if (options.fleetDepots !== undefined && !Array.isArray(options.fleetDepots)) {
    return fail('Auto-replace depots must be a list.');
  }
  let bays: number = AUTO_REPLACE_RULES.defaultDepotBays;
  if (options.depotBays !== undefined) {
    if (!isWholeNumber(options.depotBays) || options.depotBays < 1) {
      return fail('Auto-replace depot bays must be a positive whole number.');
    }
    bays = options.depotBays;
  }
  return { ok: true, opts: { registry, fleetDepots: options.fleetDepots, bays } };
}

function checkStateForLedger(state: GameState): string | null {
  if (!isRecord(state)) return 'Game state is not valid.';
  if (!Array.isArray(state.ledger)) return 'Game state needs a ledger list to record an auto-replace.';
  if (!isWholeNumber(state.day) || state.day < 0) {
    return 'Game day must be a non-negative integer to record a ledger entry.';
  }
  if (!isPositiveInt(state.nextId)) {
    return 'Game nextId must be a positive integer to record a ledger entry.';
  }
  if (!isFiniteNumber(state.money)) return 'Game cash must be a finite number to record a cash entry.';
  return null;
}

function checkNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

// --- Trigger parsing and evaluation ---

export function parseAutoReplaceTrigger(
  value: unknown,
): { ok: true; trigger: AutoReplaceTrigger } | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: 'Auto-replace trigger must be an object.' };
  const kind = value.kind;
  if (kind === 'age') {
    if (!isWholeNumber(value.minAgeTicks) || value.minAgeTicks < 1) {
      return { ok: false, error: 'Age trigger needs a positive whole number of ticks.' };
    }
    return { ok: true, trigger: { kind: 'age', minAgeTicks: value.minAgeTicks } };
  }
  if (kind === 'condition') {
    if (!isFiniteNumber(value.maxCondition) || value.maxCondition < 0 || value.maxCondition > 1) {
      return { ok: false, error: 'Condition trigger needs a max condition between 0 and 1.' };
    }
    return { ok: true, trigger: { kind: 'condition', maxCondition: value.maxCondition } };
  }
  if (kind === 'reliability') {
    if (!isFiniteNumber(value.maxReliability) || value.maxReliability < 0 || value.maxReliability > 1) {
      return { ok: false, error: 'Reliability trigger needs a max reliability between 0 and 1.' };
    }
    return { ok: true, trigger: { kind: 'reliability', maxReliability: value.maxReliability } };
  }
  if (kind === 'era') {
    if (!isWholeNumber(value.maxEra) || value.maxEra < 1 || value.maxEra > 4) {
      return { ok: false, error: 'Era trigger needs a max era from 1 to 4.' };
    }
    return { ok: true, trigger: { kind: 'era', maxEra: value.maxEra as VehicleEra } };
  }
  return { ok: false, error: `Unknown auto-replace trigger: ${String(kind)}.` };
}

// Measure one vehicle against a trigger. Pure: nothing is changed.
// Age uses the oldest unit, condition the weakest unit, reliability the vehicle reliability
// (weakest unit) and era the lead type era.
export function evaluateAutoReplaceTrigger(
  vehicle: VehicleState,
  trigger: AutoReplaceTrigger,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): TriggerEvaluation {
  const parsed = parseAutoReplaceTrigger(trigger);
  if (!parsed.ok) throw new Error(parsed.error);
  if (!isRegistryLike(registry)) throw new Error('Auto-replace registry is not valid.');
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units) || vehicle.units.length === 0) {
    throw new Error('Vehicle has no units.');
  }
  const trig = parsed.trigger;
  switch (trig.kind) {
    case 'age': {
      let value = 0;
      for (const unit of vehicle.units) {
        if (isRecord(unit) && isFiniteNumber(unit.ageTicks) && unit.ageTicks > value) {
          value = unit.ageTicks;
        }
      }
      value = Math.floor(value);
      return { due: value >= trig.minAgeTicks, value };
    }
    case 'condition': {
      let value = 1;
      for (const unit of vehicle.units) {
        const condition = isRecord(unit) ? clamp01(unit.condition) : 0;
        if (condition < value) value = condition;
      }
      value = round6(value);
      return { due: value <= trig.maxCondition, value };
    }
    case 'reliability': {
      const value = round6(getVehicleReliability(vehicle, registry));
      return { due: value <= trig.maxReliability, value };
    }
    case 'era': {
      const lead = vehicle.units[0];
      const typeId = isRecord(lead) ? lead.typeId : undefined;
      if (!isNonEmptyString(typeId)) throw new Error('Vehicle unit needs a type ID.');
      const type = registry.byId.get(typeId);
      if (!type) throw new Error(`Unknown vehicle type: ${typeId}.`);
      const value = type.era;
      return { due: value <= trig.maxEra, value };
    }
    default:
      return { due: false, value: null };
  }
}

// True when a rule trigger is due for this vehicle.
export function isReplaceDue(
  vehicle: VehicleState,
  rule: Pick<AutoReplaceRule, 'trigger'>,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): boolean {
  if (!isRecord(rule)) throw new Error('Auto-replace rule must be an object.');
  return evaluateAutoReplaceTrigger(vehicle, rule.trigger, registry).due;
}

// --- Target parsing ---

function targetShapeError(raw: unknown): string | null {
  if (!isRecord(raw)) return 'Auto-replace target must be an object.';
  const scope = raw.scope;
  if (!isAutoReplaceScope(scope)) return `Unknown auto-replace target scope: ${String(scope)}.`;
  if (scope === 'wagons') {
    if (!Array.isArray(raw.wagonTypeIds)) return 'Wagon types must be a list.';
    if (raw.wagonTypeIds.length === 0) return 'Wagon target needs at least one wagon type.';
    for (const item of raw.wagonTypeIds) {
      if (!isNonEmptyString(item)) return 'Wagon type must be a non-empty string.';
    }
    return null;
  }
  if (!isNonEmptyString(raw.typeId)) return 'Target vehicle type must be a non-empty string.';
  if (scope === 'consist' && raw.wagonTypeIds !== undefined) {
    if (!Array.isArray(raw.wagonTypeIds)) return 'Wagon types must be a list.';
    for (const item of raw.wagonTypeIds) {
      if (!isNonEmptyString(item)) return 'Wagon type must be a non-empty string.';
    }
  }
  if (scope === 'wagon') {
    const hasIndex = raw.wagonIndex !== undefined;
    const hasFrom = raw.fromTypeId !== undefined;
    if (hasIndex === hasFrom) return 'Wagon target needs either a wagon index or a source wagon type ID.';
    if (hasIndex && (!isWholeNumber(raw.wagonIndex) || raw.wagonIndex < 0)) {
      return 'Wagon index must be a non-negative whole number.';
    }
    if (hasFrom && !isNonEmptyString(raw.fromTypeId)) {
      return 'Source wagon type must be a non-empty string.';
    }
  }
  return null;
}

function parseWagonTypes(
  rawList: unknown,
  registry: VehicleRegistry,
): { ok: true; types: VehicleType[] } | { ok: false; error: string } {
  if (!Array.isArray(rawList)) return { ok: false, error: 'Wagon types must be a list.' };
  const types: VehicleType[] = [];
  for (const item of rawList) {
    if (!isNonEmptyString(item)) return { ok: false, error: 'Wagon type must be a non-empty string.' };
    const type = registry.byId.get(item);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${item}.` };
    if (!isTrainWagonType(type)) return { ok: false, error: `Type ${type.id} is not a wagon.` };
    types.push(type);
  }
  return { ok: true, types };
}

function parseTarget(
  raw: unknown,
  transport: TransportKind,
  registry: VehicleRegistry,
): { ok: true; parsed: ParsedTarget } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Auto-replace target must be an object.' };
  const scope = raw.scope;
  if (!isAutoReplaceScope(scope)) {
    return { ok: false, error: `Unknown auto-replace target scope: ${String(scope)}.` };
  }
  if (transport !== 'train' && scope !== 'vehicle') {
    return { ok: false, error: `A ${transport} target needs the vehicle scope.` };
  }
  if (transport === 'train' && scope === 'vehicle') {
    return { ok: false, error: 'A train target needs the loco, consist, wagons or wagon scope.' };
  }
  const shapeError = targetShapeError(raw);
  if (shapeError) return { ok: false, error: shapeError };

  if (scope === 'vehicle') {
    const typeId = raw.typeId as string;
    const type = registry.byId.get(typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${typeId}.` };
    if (type.transport !== transport) {
      return { ok: false, error: `Type ${type.id} is a ${type.transport}, not a ${transport}.` };
    }
    return {
      ok: true,
      parsed: { target: { scope: 'vehicle', typeId }, leadType: type, wagonTypes: [] },
    };
  }

  if (scope === 'loco') {
    const typeId = raw.typeId as string;
    const type = registry.byId.get(typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${typeId}.` };
    if (!isTrainLocoType(type)) return { ok: false, error: `Type ${type.id} is not a locomotive.` };
    return {
      ok: true,
      parsed: { target: { scope: 'loco', typeId }, leadType: type, wagonTypes: [] },
    };
  }

  if (scope === 'consist') {
    const typeId = raw.typeId as string;
    const type = registry.byId.get(typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${typeId}.` };
    if (!isTrainLocoType(type)) return { ok: false, error: `Type ${type.id} is not a locomotive.` };
    const wagonResult = raw.wagonTypeIds === undefined ? { ok: true as const, types: [] as VehicleType[] } : parseWagonTypes(raw.wagonTypeIds, registry);
    if (!wagonResult.ok) return { ok: false, error: wagonResult.error };
    if (wagonResult.types.length > type.maxWagons) {
      return {
        ok: false,
        error: `A ${type.id} can pull at most ${type.maxWagons} wagons.`,
      };
    }
    return {
      ok: true,
      parsed: {
        target: { scope: 'consist', typeId, wagonTypeIds: wagonResult.types.map((wagon) => wagon.id) },
        leadType: type,
        wagonTypes: wagonResult.types,
      },
    };
  }

  if (scope === 'wagons') {
    const shape = targetShapeError(raw);
    if (shape) return { ok: false, error: shape };
    const wagonResult = parseWagonTypes(raw.wagonTypeIds, registry);
    if (!wagonResult.ok) return { ok: false, error: wagonResult.error };
    return {
      ok: true,
      parsed: {
        target: { scope: 'wagons', wagonTypeIds: wagonResult.types.map((wagon) => wagon.id) },
        leadType: null,
        wagonTypes: wagonResult.types,
      },
    };
  }

  // scope === 'wagon'
  const typeId = raw.typeId as string;
  const type = registry.byId.get(typeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${typeId}.` };
  if (!isTrainWagonType(type)) return { ok: false, error: `Type ${type.id} is not a wagon.` };
  if (raw.wagonIndex !== undefined) {
    return {
      ok: true,
      parsed: {
        target: { scope: 'wagon', typeId, wagonIndex: raw.wagonIndex as number },
        leadType: type,
        wagonTypes: [],
      },
    };
  }
  const fromTypeId = raw.fromTypeId as string;
  const fromType = registry.byId.get(fromTypeId);
  if (!fromType) return { ok: false, error: `Unknown vehicle type: ${fromTypeId}.` };
  if (!isTrainWagonType(fromType)) return { ok: false, error: `Type ${fromType.id} is not a wagon.` };
  return {
    ok: true,
    parsed: {
      target: { scope: 'wagon', typeId, fromTypeId },
      leadType: type,
      wagonTypes: [],
    },
  };
}

function checkEraTarget(
  trigger: AutoReplaceTrigger,
  leadType: VehicleType | null,
): string | null {
  if (trigger.kind !== 'era') return null;
  if (leadType === null) {
    return 'Era rules need a target that raises the vehicle era (vehicle, loco or consist).';
  }
  if (leadType.era <= trigger.maxEra) {
    return `Era trigger needs a target type newer than era ${trigger.maxEra}.`;
  }
  return null;
}

// --- Depot resolution ---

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

function resolveDepot(state: GameState, depotId: number, opts: ResolvedOptions): ResolvedDepot | null {
  const extra = opts.fleetDepots;
  if (extra) {
    const found = extra.find((depot) => isUsableFleetDepot(depot) && depot.id === depotId);
    if (found) {
      const tile = { x: found.tile.x, y: found.tile.y };
      return {
        id: found.id,
        kind: found.kind,
        tile,
        entry: entryTile(tile, found.orientation),
        tiles: collectDepotTiles(found, tile),
      };
    }
  }
  const legacy = Array.isArray(state.depots) ? state.depots.find((depot) => depot.id === depotId) : undefined;
  if (!legacy) return null;
  const tile = { x: legacy.tile.x, y: legacy.tile.y };
  return {
    id: legacy.id,
    kind: 'road_depot',
    tile,
    entry: entryTile(tile, legacy.orientation),
    tiles: [tile],
  };
}

function checkDepotFor(
  state: GameState,
  depotId: unknown,
  transport: TransportKind,
  opts: ResolvedOptions,
): { ok: true; depot: ResolvedDepot } | { ok: false; error: string } {
  const needed = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isPositiveInt(depotId)) {
    return { ok: false, error: `Auto-replacing a ${transport} needs a ${needed}.` };
  }
  const depot = resolveDepot(state, depotId, opts);
  if (!depot) return { ok: false, error: `Unknown depot: ${depotId}.` };
  if (depot.kind !== needed) {
    return {
      ok: false,
      error: `Auto-replacing a ${transport} needs a ${needed}; depot ${depotId} is a ${depot.kind}.`,
    };
  }
  return { ok: true, depot };
}

function isAtDepot(tile: TileCoord, depot: ResolvedDepot): boolean {
  if (tileEquals(tile, depot.tile) || tileEquals(tile, depot.entry)) return true;
  return depot.tiles.some((candidate) => tileEquals(candidate, tile));
}

// Vehicles parked at the depot, excluding one vehicle whose bay frees up (the old vehicle in a
// whole replacement).
function countVehiclesAtDepot(state: GameState, depot: ResolvedDepot, excludeId: number | null): number {
  if (!Array.isArray(state.vehicles)) return 0;
  let count = 0;
  for (const vehicle of state.vehicles) {
    if (!isRecord(vehicle) || vehicle.id === excludeId) continue;
    if (!isUsableTile(vehicle.tile)) continue;
    if (isAtDepot(vehicle.tile, depot)) count++;
  }
  return count;
}

// --- Rule book storage ---

function readBook(state: GameState): { ok: true; book: AutoReplaceBook | null } | { ok: false; error: string } {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  const raw: unknown = (state as AutoReplaceHolder).autoReplace;
  if (raw === undefined) return { ok: true, book: null };
  if (!isRecord(raw) || !Array.isArray(raw.rules) || !Array.isArray(raw.maintain)) {
    return { ok: false, error: 'Auto-replace book is not valid.' };
  }
  return { ok: true, book: raw as unknown as AutoReplaceBook };
}

function ensureBook(state: GameState, existing: AutoReplaceBook | null): AutoReplaceBook {
  if (existing) return existing;
  const book: AutoReplaceBook = { rules: [], maintain: [] };
  (state as AutoReplaceHolder).autoReplace = book;
  return book;
}

// Auto-replace rules, in rule order. Empty when no rules are stored.
export function getAutoReplaceRules(state: GameState): AutoReplaceRule[] {
  const read = readBook(state);
  if (!read.ok) throw new Error(read.error);
  return read.book ? [...read.book.rules] : [];
}

// Maintain-count rules, in rule order. Empty when no rules are stored.
export function getMaintainCountRules(state: GameState): MaintainCountRule[] {
  const read = readBook(state);
  if (!read.ok) throw new Error(read.error);
  return read.book ? [...read.book.maintain] : [];
}

interface ValidatedRuleFields {
  vehicleId: number | null;
  transport: TransportKind;
  trigger: AutoReplaceTrigger;
  target: AutoReplaceTarget;
  depotId: number;
}

function validateRuleInput(
  state: GameState,
  raw: unknown,
  opts: ResolvedOptions,
): { ok: true; fields: ValidatedRuleFields } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Auto-replace rule must be an object.' };
  const transport = raw.transport;
  if (!isTransportKind(transport)) {
    return { ok: false, error: `Unknown vehicle transport: ${String(transport)}.` };
  }
  const triggerResult = parseAutoReplaceTrigger(raw.trigger);
  if (!triggerResult.ok) return { ok: false, error: triggerResult.error };
  const trigger = triggerResult.trigger;
  const targetResult = parseTarget(raw.target, transport, opts.registry);
  if (!targetResult.ok) return { ok: false, error: targetResult.error };
  const parsedTarget = targetResult.parsed;
  const eraError = checkEraTarget(trigger, parsedTarget.leadType);
  if (eraError) return { ok: false, error: eraError };

  const depotCheck = checkDepotFor(state, raw.depotId, transport, opts);
  if (!depotCheck.ok) return { ok: false, error: depotCheck.error };

  let vehicleId: number | null = null;
  if (raw.vehicleId !== undefined && raw.vehicleId !== null) {
    if (!isPositiveInt(raw.vehicleId)) {
      return { ok: false, error: 'Vehicle ID must be a positive integer or null.' };
    }
    vehicleId = raw.vehicleId;
    if (!Array.isArray(state.vehicles)) return { ok: false, error: 'Game state needs a vehicle list.' };
    const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === vehicleId);
    if (!vehicle) return { ok: false, error: `Unknown vehicle: ${vehicleId}.` };
    if (vehicle.transport !== transport) {
      return { ok: false, error: `Vehicle ${vehicle.name} is a ${vehicle.transport}, not a ${transport}.` };
    }
  }

  return {
    ok: true,
    fields: {
      vehicleId,
      transport,
      trigger,
      target: parsedTarget.target,
      depotId: raw.depotId as number,
    },
  };
}

// Add an auto-replace rule. The rule ID comes from GameState.nextId. Nothing changes on failure.
export function addAutoReplaceRule(
  state: GameState,
  input: AutoReplaceRuleInput,
  options: AutoReplaceOptions = {},
): AutoReplaceRuleResult {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  if (!isPositiveInt(state.nextId)) {
    return { ok: false, error: 'Game nextId must be a positive integer to assign a rule ID.' };
  }
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return { ok: false, error: optsResult.error };
  const read = readBook(state);
  if (!read.ok) return { ok: false, error: read.error };
  if (read.book && read.book.rules.length >= AUTO_REPLACE_RULES.maxRulesPerCompany) {
    return {
      ok: false,
      error: `Auto-replace rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`,
    };
  }
  const fieldsResult = validateRuleInput(state, input, optsResult.opts);
  if (!fieldsResult.ok) return { ok: false, error: fieldsResult.error };
  const book = ensureBook(state, read.book);
  const rule: AutoReplaceRule = {
    id: state.nextId++,
    vehicleId: fieldsResult.fields.vehicleId,
    transport: fieldsResult.fields.transport,
    trigger: fieldsResult.fields.trigger,
    target: fieldsResult.fields.target,
    depotId: fieldsResult.fields.depotId,
  };
  book.rules.push(rule);
  return { ok: true, rule };
}

// Remove an auto-replace rule by ID.
export function removeAutoReplaceRule(
  state: GameState,
  ruleId: number,
): { ok: boolean; error?: string; rule?: AutoReplaceRule } {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  if (!isPositiveInt(ruleId)) return { ok: false, error: 'Rule ID must be a positive integer.' };
  const read = readBook(state);
  if (!read.ok) return { ok: false, error: read.error };
  const book = read.book;
  if (!book) return { ok: false, error: `Unknown auto-replace rule: ${ruleId}.` };
  const index = book.rules.findIndex((rule) => isRecord(rule) && rule.id === ruleId);
  if (index === -1) return { ok: false, error: `Unknown auto-replace rule: ${ruleId}.` };
  const [removed] = book.rules.splice(index, 1);
  return { ok: true, rule: removed };
}

function validateMaintainInput(
  state: GameState,
  raw: unknown,
  opts: ResolvedOptions,
): { ok: true; fields: Omit<MaintainCountRule, 'id'> } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Maintain rule must be an object.' };
  const transport = raw.transport;
  if (!isTransportKind(transport)) {
    return { ok: false, error: `Unknown vehicle transport: ${String(transport)}.` };
  }
  if (!isPositiveInt(raw.routeId)) return { ok: false, error: 'Route ID must be a positive integer.' };
  if (!Array.isArray(state.routes)) return { ok: false, error: 'Game state needs a route list.' };
  const route = state.routes.find((candidate) => isRecord(candidate) && candidate.id === raw.routeId);
  if (!route) return { ok: false, error: `Unknown route: ${raw.routeId}.` };
  if (route.transport !== transport) {
    return {
      ok: false,
      error: `Route ${raw.routeId} is a ${route.transport} route, not a ${transport} route.`,
    };
  }

  if (!isNonEmptyString(raw.typeId)) {
    return { ok: false, error: 'Target vehicle type must be a non-empty string.' };
  }
  const type = opts.registry.byId.get(raw.typeId);
  if (!type) return { ok: false, error: `Unknown vehicle type: ${raw.typeId}.` };
  if (type.transport !== transport) {
    return { ok: false, error: `Type ${type.id} is a ${type.transport}, not a ${transport}.` };
  }

  let wagonTypeIds: string[] = [];
  if (transport === 'train') {
    if (!isTrainLocoType(type)) return { ok: false, error: `Type ${type.id} is not a locomotive.` };
    const wagonResult =
      raw.wagonTypeIds === undefined ? { ok: true as const, types: [] as VehicleType[] } : parseWagonTypes(raw.wagonTypeIds, opts.registry);
    if (!wagonResult.ok) return { ok: false, error: wagonResult.error };
    if (wagonResult.types.length > type.maxWagons) {
      return { ok: false, error: `A ${type.id} can pull at most ${type.maxWagons} wagons.` };
    }
    wagonTypeIds = wagonResult.types.map((wagon) => wagon.id);
  } else if (raw.wagonTypeIds !== undefined) {
    if (!Array.isArray(raw.wagonTypeIds) || raw.wagonTypeIds.length > 0) {
      return { ok: false, error: 'Only a train template takes wagon type IDs.' };
    }
  }

  if (!isWholeNumber(raw.count) || raw.count < 1) {
    return { ok: false, error: 'Maintain count must be a positive whole number.' };
  }
  if (raw.count > AUTO_REPLACE_RULES.maxMaintainCount) {
    return {
      ok: false,
      error: `Maintain count must be at most ${AUTO_REPLACE_RULES.maxMaintainCount}.`,
    };
  }

  const depotCheck = checkDepotFor(state, raw.depotId, transport, opts);
  if (!depotCheck.ok) return { ok: false, error: depotCheck.error };

  return {
    ok: true,
    fields: {
      routeId: raw.routeId,
      transport,
      typeId: raw.typeId,
      wagonTypeIds,
      count: raw.count,
      depotId: raw.depotId as number,
    },
  };
}

// Add a maintain-count rule. The rule ID comes from GameState.nextId. Nothing changes on failure.
export function addMaintainCountRule(
  state: GameState,
  input: MaintainCountRuleInput,
  options: AutoReplaceOptions = {},
): MaintainCountRuleResult {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  if (!isPositiveInt(state.nextId)) {
    return { ok: false, error: 'Game nextId must be a positive integer to assign a rule ID.' };
  }
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return { ok: false, error: optsResult.error };
  const read = readBook(state);
  if (!read.ok) return { ok: false, error: read.error };
  if (read.book && read.book.maintain.length >= AUTO_REPLACE_RULES.maxRulesPerCompany) {
    return {
      ok: false,
      error: `Maintain rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`,
    };
  }
  const fieldsResult = validateMaintainInput(state, input, optsResult.opts);
  if (!fieldsResult.ok) return { ok: false, error: fieldsResult.error };
  const book = ensureBook(state, read.book);
  const rule: MaintainCountRule = { id: state.nextId++, ...fieldsResult.fields };
  book.maintain.push(rule);
  return { ok: true, rule };
}

// Remove a maintain-count rule by ID.
export function removeMaintainCountRule(
  state: GameState,
  ruleId: number,
): { ok: boolean; error?: string; rule?: MaintainCountRule } {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  if (!isPositiveInt(ruleId)) return { ok: false, error: 'Rule ID must be a positive integer.' };
  const read = readBook(state);
  if (!read.ok) return { ok: false, error: read.error };
  const book = read.book;
  if (!book) return { ok: false, error: `Unknown maintain-count rule: ${ruleId}.` };
  const index = book.maintain.findIndex((rule) => isRecord(rule) && rule.id === ruleId);
  if (index === -1) return { ok: false, error: `Unknown maintain-count rule: ${ruleId}.` };
  const [removed] = book.maintain.splice(index, 1);
  return { ok: true, rule: removed };
}

// --- Replace planning ---

function hasCargo(vehicle: VehicleState): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  for (const unit of vehicle.units) {
    if (!isRecord(unit)) continue;
    const cargo = unit.cargo;
    if (isRecord(cargo) && typeof cargo.amount === 'number' && cargo.amount > 0) return true;
  }
  return false;
}

function makeUnitChange(
  units: VehicleState['units'],
  unitIndex: number,
  toType: VehicleType,
  registry: VehicleRegistry,
): { ok: true; change: AutoReplaceChange } | { ok: false; error: string } {
  const unit = units[unitIndex];
  if (!isRecord(unit) || !isPositiveInt(unit.id) || !isNonEmptyString(unit.typeId)) {
    return { ok: false, error: 'Vehicle unit is not valid.' };
  }
  const oldType = registry.byId.get(unit.typeId);
  if (!oldType) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
  const resale = getUnitResaleValue(unit, oldType);
  return {
    ok: true,
    change: {
      unitIndex,
      unitId: unit.id,
      fromTypeId: unit.typeId,
      toTypeId: toType.id,
      cost: toType.purchaseCost,
      resale,
    },
  };
}

function planReplace(
  state: GameState,
  request: ReplaceVehicleRequest,
  opts: ResolvedOptions,
): { ok: true; plan: ReplacePlan } | ReplaceFailure {
  if (!isRecord(state)) return fail('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) {
    return fail('Game state needs a vehicle list to auto-replace.');
  }
  // Repair the legacy truck mirror first so checks and actions see the same fleet.
  syncFleetFromTruck(state);

  const raw: unknown = request;
  if (!isRecord(raw)) return fail('Auto-replace request must be an object.');
  if (!isPositiveInt(raw.vehicleId)) return fail('Vehicle ID must be a positive integer.');
  const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === raw.vehicleId);
  if (!vehicle) return fail(`Unknown vehicle: ${raw.vehicleId}.`);

  const noteError = checkNote(raw.note);
  if (noteError) return fail(noteError);
  const stateError = checkStateForLedger(state);
  if (stateError) return fail(stateError);

  const transport = vehicle.transport;
  if (!isTransportKind(transport)) {
    return fail(`Unknown vehicle transport: ${String(transport)}.`);
  }

  // The legacy single truck is driven by the old truck simulation; fleet vehicles replace cleanly.
  if (state.truck !== null && state.truck !== undefined) {
    const mirror = findTruckMirror(state);
    if (mirror !== null && mirror.id === vehicle.id) {
      return fail('The legacy truck cannot be auto-replaced; sell it and buy a fleet truck.');
    }
  }

  // Only a stationary vehicle that is not in service or sold can be replaced.
  const status = vehicle.status;
  if (
    status === 'driving' ||
    (Array.isArray(vehicle.path) && vehicle.path.length > 0) ||
    (typeof vehicle.progress === 'number' && vehicle.progress > 0)
  ) {
    return fail(`Vehicle ${vehicle.name} is in transit and cannot be replaced.`);
  }
  if (status === 'servicing') {
    return fail(`Vehicle ${vehicle.name} is already being serviced or refitted.`);
  }
  if (status === 'dwelling' || status === 'queued') {
    return fail(`Vehicle ${vehicle.name} is busy at a stop and cannot be replaced.`);
  }
  if (status === 'sold') {
    return fail(`Vehicle ${vehicle.name} cannot be replaced while sold.`);
  }
  if (status !== 'idle' && status !== 'paused' && status !== 'waitingForRoute') {
    return fail(`Vehicle ${vehicle.name} cannot be replaced while ${String(status)}.`);
  }
  if (!Array.isArray(vehicle.units) || vehicle.units.length === 0) {
    return fail(`Vehicle ${vehicle.name} has no units.`);
  }
  if (hasCargo(vehicle)) {
    return fail(`Vehicle ${vehicle.name} is carrying cargo; unload it before replacement.`);
  }

  const targetResult = parseTarget(raw.target, transport, opts.registry);
  if (!targetResult.ok) return fail(targetResult.error);
  const parsedTarget = targetResult.parsed;
  const target = parsedTarget.target;

  const depotCheck = checkDepotFor(state, raw.depotId, transport, opts);
  if (!depotCheck.ok) return fail(depotCheck.error);
  const depot = depotCheck.depot;
  // The vehicle must be at the depot where the replacement is booked, the same rule as
  // FLT-010 service. The depot anchor tile, entry tile and every listed depot tile count.
  if (!isUsableTile(vehicle.tile) || !isAtDepot(vehicle.tile, depot)) {
    return fail(`Vehicle ${vehicle.name} must be parked at depot ${depot.id} to be auto-replaced.`);
  }

  // Route and order index checks (both whole replacement and in-place swaps rely on them).
  if (vehicle.routeId !== null) {
    if (!Array.isArray(state.routes)) return fail('Game state needs a route list.');
    const route = state.routes.find((candidate) => isRecord(candidate) && candidate.id === vehicle.routeId);
    if (!route) return fail(`Vehicle ${vehicle.name} has an unknown route.`);
    if (!Array.isArray(route.orders)) return fail(`Route ${route.id} has no order list.`);
    if (!isWholeNumber(vehicle.currentOrder) || vehicle.currentOrder < -1 || vehicle.currentOrder >= route.orders.length) {
      return fail(`Vehicle ${vehicle.name} has an invalid order index.`);
    }
  }

  const note = typeof raw.note === 'string' ? raw.note : undefined;
  const scope = target.scope;

  // --- Whole vehicle replacement: vehicle and consist scopes ---
  if (scope === 'vehicle' || scope === 'consist') {
    const leadType = parsedTarget.leadType;
    if (!leadType) return fail('Target vehicle type is missing.');
    const wagonTypes = scope === 'consist' ? parsedTarget.wagonTypes : [];
    let cost = leadType.purchaseCost;
    for (const wagon of wagonTypes) cost += wagon.purchaseCost;
    const resaleQuote = quoteVehicleResale(vehicle, opts.registry);
    if (!resaleQuote.ok) return fail(resaleQuote.error);
    const resale = resaleQuote.resale;
    const netCost = cost - resale;
    const extra = { cost, resale, netCost };

    const occupied = countVehiclesAtDepot(state, depot, vehicle.id);
    if (occupied >= opts.bays) {
      return fail(`Depot ${depot.id} has no free bay.`, extra);
    }

    if (state.money < cost) return fail('Not enough money for auto-replace.', extra);

    const buyRequest: BuyVehicleRequest = {
      transport,
      typeId: target.typeId,
      depotId: depot.id,
      name: vehicle.name,
      routeId: vehicle.routeId,
      groupId: vehicle.groupId,
    };
    if (transport === 'train') buyRequest.wagonTypeIds = parsedTarget.wagonTypes.map((wagon) => wagon.id);

    const buyCheck = checkBuyVehicle(state, buyRequest, {
      registry: opts.registry,
      fleetDepots: opts.fleetDepots,
    });
    if (!buyCheck.ok) return fail(buyCheck.error ?? 'Auto-replace purchase is not valid.', extra);

    const sellCheck = checkSellVehicle(
      state,
      { vehicleId: vehicle.id, depotId: depot.id },
      {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
        resaleValue: (candidate) => getVehicleResaleValue(candidate, opts.registry),
      },
    );
    if (!sellCheck.ok) return fail(sellCheck.error ?? 'Auto-replace sale is not valid.', extra);

    const quote: AutoReplaceQuote = {
      vehicleId: vehicle.id,
      depotId: depot.id,
      transport,
      scope,
      cost,
      resale,
      netCost,
      targetTypeId: target.typeId,
      wagonTypeIds: parsedTarget.wagonTypes.map((wagon) => wagon.id),
      changes: [],
      replacesVehicle: true,
    };
    return {
      ok: true,
      plan: { ok: true, quote, vehicle, depot, note, buyRequest, changes: [] },
    };
  }

  // --- Train unit replacement: loco, wagons and wagon scopes (in place) ---
  const units = vehicle.units;
  const changes: AutoReplaceChange[] = [];
  if (scope === 'loco') {
    const locoType = parsedTarget.leadType;
    if (!locoType) return fail('Target vehicle type is missing.');
    if (!isTrainLocoType(locoType)) return fail(`Type ${locoType.id} is not a locomotive.`);
    const currentWagons = units.length - 1;
    if (currentWagons > locoType.maxWagons) {
      return fail(
        `Locomotive ${locoType.id} can pull at most ${locoType.maxWagons} wagons; this train has ${currentWagons}.`,
      );
    }
    const changeResult = makeUnitChange(units, 0, locoType, opts.registry);
    if (!changeResult.ok) return fail(changeResult.error);
    changes.push(changeResult.change);
  } else if (scope === 'wagons') {
    const currentWagons = units.length - 1;
    if (currentWagons < 1) return fail(`Vehicle ${vehicle.name} has no wagons.`);
    const locoUnit = units[0];
    const locoTypeId = isRecord(locoUnit) && isNonEmptyString(locoUnit.typeId) ? locoUnit.typeId : '';
    const locoType = opts.registry.byId.get(locoTypeId);
    if (!locoType) return fail(`Unknown vehicle type: ${locoTypeId}.`);
    const targetWagons = parsedTarget.target.scope === 'wagons' ? parsedTarget.target.wagonTypeIds : [];
    if (targetWagons.length !== currentWagons) {
      return fail(`Wagon set needs ${currentWagons} wagon type(s) to match this train.`);
    }
    if (isTrainLocoType(locoType) && currentWagons > locoType.maxWagons) {
      return fail(
        `Locomotive ${locoType.id} can pull at most ${locoType.maxWagons} wagons; this train has ${currentWagons}.`,
      );
    }
    for (let i = 0; i < parsedTarget.wagonTypes.length; i++) {
      const changeResult = makeUnitChange(units, i + 1, parsedTarget.wagonTypes[i], opts.registry);
      if (!changeResult.ok) return fail(changeResult.error);
      changes.push(changeResult.change);
    }
  } else {
    // scope === 'wagon'
    const currentWagons = units.length - 1;
    if (currentWagons < 1) return fail(`Vehicle ${vehicle.name} has no wagons.`);
    const wagonType = parsedTarget.leadType;
    if (!wagonType) return fail('Target vehicle type is missing.');
    if (target.scope !== 'wagon') return fail('Target vehicle type is missing.');
    let indices: number[];
    if ('wagonIndex' in target) {
      if (target.wagonIndex > currentWagons - 1) {
        return fail(`Wagon index ${target.wagonIndex} is out of range.`);
      }
      indices = [target.wagonIndex + 1];
    } else if ('fromTypeId' in target) {
      indices = [];
      for (let i = 1; i < units.length; i++) {
        const unit = units[i];
        if (isRecord(unit) && unit.typeId === target.fromTypeId) indices.push(i);
      }
      if (indices.length === 0) {
        return fail(`Vehicle ${vehicle.name} has no ${target.fromTypeId} wagons.`);
      }
    } else {
      indices = [];
    }
    for (const index of indices) {
      const changeResult = makeUnitChange(units, index, wagonType, opts.registry);
      if (!changeResult.ok) return fail(changeResult.error);
      changes.push(changeResult.change);
    }
  }

  let cost = 0;
  let resale = 0;
  for (const change of changes) {
    cost += change.cost;
    resale += change.resale;
  }
  const netCost = cost - resale;
  const extra = { cost, resale, netCost };
  if (state.money + resale < cost) return fail('Not enough money for auto-replace.', extra);

  const quote: AutoReplaceQuote = {
    vehicleId: vehicle.id,
    depotId: depot.id,
    transport,
    scope,
    cost,
    resale,
    netCost,
    targetTypeId: scope === 'wagons' ? null : ((target as { typeId?: string }).typeId ?? null),
    wagonTypeIds: scope === 'wagons' && target.scope === 'wagons' ? [...target.wagonTypeIds] : [],
    changes: changes.map((change) => ({ ...change })),
    replacesVehicle: false,
  };
  return { ok: true, plan: { ok: true, quote, vehicle, depot, note, changes } };
}

function executeWholeReplace(
  state: GameState,
  plan: ReplacePlan,
  opts: ResolvedOptions,
): AutoReplaceActionResult {
  const old = plan.vehicle;
  const buyRequest = plan.buyRequest;
  if (!buyRequest) return { ok: false, error: 'Auto-replace purchase plan is missing.' };
  const buyResult = buyVehicle(state, buyRequest, {
    registry: opts.registry,
    fleetDepots: opts.fleetDepots,
  });
  if (!buyResult.ok || !buyResult.vehicle) {
    return { ok: false, error: buyResult.error ?? 'Auto-replace purchase failed.' };
  }
  const newVehicle = buyResult.vehicle;
  const cost = buyResult.cost ?? plan.quote.cost;
  // Keep the old route progress: route and group are copied by the buy request.
  newVehicle.currentOrder = old.currentOrder;

  const purchaseEntry = recordLedgerEntry(state, {
    category: 'vehicle_purchase',
    amount: -cost,
    refId: newVehicle.id,
    note: plan.note ?? 'Auto-replace purchase',
  });
  const saleResult = sellVehicleWithResale(
    state,
    { vehicleId: old.id, depotId: plan.depot.id },
    {
      registry: opts.registry,
      fleetDepots: opts.fleetDepots,
      note: plan.note ?? `Auto-replace sale of ${old.name}`,
    },
  );
  if (!saleResult.ok) {
    return { ok: false, error: saleResult.error ?? 'Auto-replace sale failed.' };
  }
  const resale = saleResult.resale ?? plan.quote.resale;
  const entries: LedgerEntry[] = [purchaseEntry];
  if (saleResult.ledgerEntry) entries.push(saleResult.ledgerEntry);
  return {
    ok: true,
    quote: plan.quote,
    vehicle: newVehicle,
    soldVehicle: saleResult.vehicle,
    cost,
    resale,
    netCost: cost - resale,
    entries,
  };
}

function executeUnitReplace(state: GameState, plan: ReplacePlan): AutoReplaceActionResult {
  const vehicle = plan.vehicle;
  const cost = plan.quote.cost;
  const resale = plan.quote.resale;
  for (const change of plan.changes) {
    const index = vehicle.units.findIndex((unit) => isRecord(unit) && unit.id === change.unitId);
    if (index === -1) continue;
    const unit = vehicle.units[index];
    unit.typeId = change.toTypeId;
    unit.condition = 1;
    unit.mileage = 0;
    unit.ageTicks = 0;
  }
  // The lead unit defines the vehicle type ID (loco swaps change it; wagon swaps do not).
  if (isRecord(vehicle.units[0]) && isNonEmptyString(vehicle.units[0].typeId)) {
    vehicle.typeId = vehicle.units[0].typeId;
  }
  state.money = state.money + resale - cost;
  const entries: LedgerEntry[] = [];
  if (resale > 0) {
    entries.push(
      recordLedgerEntry(state, {
        category: 'vehicle_sale',
        amount: resale,
        refId: vehicle.id,
        note: plan.note ?? `Auto-replace trade-in for ${vehicle.name}`,
      }),
    );
  }
  entries.push(
    recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: -cost,
      refId: vehicle.id,
      note: plan.note ?? 'Auto-replace purchase',
    }),
  );
  return {
    ok: true,
    quote: plan.quote,
    vehicle,
    cost,
    resale,
    netCost: cost - resale,
    entries,
  };
}

// --- Replace actions ---

// Check a single replacement without changing cash, vehicles or the ledger. Returns the quote
// (cost, resale, net cost and unit changes) when the replacement is allowed.
export function checkReplaceVehicle(
  state: GameState,
  request: ReplaceVehicleRequest,
  options: AutoReplaceOptions = {},
): AutoReplaceActionResult {
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return optsResult;
  const planResult = planReplace(state, request, optsResult.opts);
  if (!planResult.ok) return planResult;
  const quote = planResult.plan.quote;
  return { ok: true, quote, cost: quote.cost, resale: quote.resale, netCost: quote.netCost };
}

// Replace one vehicle with a chosen target. Whole replacement (vehicle and consist scopes)
// sells the old vehicle at the depot and buys the new one with the same route assignment.
// Train unit scopes (loco, wagons and wagon) swap units in place on the same vehicle. Failed
// calls change nothing.
export function replaceVehicle(
  state: GameState,
  request: ReplaceVehicleRequest,
  options: AutoReplaceOptions = {},
): AutoReplaceActionResult {
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return optsResult;
  const planResult = planReplace(state, request, optsResult.opts);
  if (!planResult.ok) return planResult;
  const plan = planResult.plan;
  return plan.buyRequest ? executeWholeReplace(state, plan, optsResult.opts) : executeUnitReplace(state, plan);
}

// --- Rule runs ---

function ruleFailure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

// Run every auto-replace rule once. Each rule checks its due vehicles and tries a replacement.
// A failed replacement is reported in the results and does not stop the other rules.
export function runAutoReplace(
  state: GameState,
  options: AutoReplaceOptions = {},
): AutoReplaceRunResult {
  if (!isRecord(state)) return ruleFailure('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) return ruleFailure('Game state needs a vehicle list to auto-replace.');
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return ruleFailure(optsResult.error);
  const read = readBook(state);
  if (!read.ok) return ruleFailure(read.error);
  const validationErrors = validateAutoReplace(state);
  if (validationErrors.length > 0) return ruleFailure(validationErrors[0]);
  const rules = read.book ? [...read.book.rules] : [];
  const results: AutoReplaceOutcome[] = [];
  let replaced = 0;
  let failed = 0;
  let totalCost = 0;
  let totalResale = 0;

  for (const rule of rules) {
    const candidateIds: number[] = [];
    if (rule.vehicleId !== null) {
      const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === rule.vehicleId);
      if (!vehicle) {
        results.push({
          ruleId: rule.id,
          vehicleId: rule.vehicleId,
          replaced: false,
          error: `Unknown vehicle: ${rule.vehicleId}.`,
        });
        failed++;
        continue;
      }
      if (vehicle.transport !== rule.transport) {
        results.push({
          ruleId: rule.id,
          vehicleId: rule.vehicleId,
          replaced: false,
          error: `Vehicle ${vehicle.name} is a ${vehicle.transport}, not a ${rule.transport}.`,
        });
        failed++;
        continue;
      }
      let due = false;
      try {
        due = evaluateAutoReplaceTrigger(vehicle, rule.trigger, optsResult.opts.registry).due;
      } catch {
        due = false;
      }
      if (due) candidateIds.push(vehicle.id);
    } else {
      for (const vehicle of state.vehicles) {
        if (!isRecord(vehicle) || vehicle.transport !== rule.transport) continue;
        let due = false;
        try {
          due = evaluateAutoReplaceTrigger(vehicle, rule.trigger, optsResult.opts.registry).due;
        } catch {
          due = false;
        }
        if (due) candidateIds.push(vehicle.id);
      }
    }

    for (const vehicleId of candidateIds) {
      const vehicle = state.vehicles.find((candidate) => isRecord(candidate) && candidate.id === vehicleId);
      if (!vehicle) continue;
      const result = replaceVehicle(
        state,
        { vehicleId, depotId: rule.depotId, target: rule.target },
        options,
      );
      if (result.ok) {
        replaced++;
        totalCost += result.cost ?? 0;
        totalResale += result.resale ?? 0;
        results.push({
          ruleId: rule.id,
          vehicleId,
          replaced: true,
          resultVehicleId: result.vehicle ? result.vehicle.id : undefined,
          scope: result.quote?.scope,
          cost: result.cost,
          resale: result.resale,
        });
      } else {
        failed++;
        results.push({
          ruleId: rule.id,
          vehicleId,
          replaced: false,
          scope: result.quote?.scope,
          cost: result.cost,
          resale: result.resale,
          error: result.error ?? 'Auto-replace failed.',
        });
      }
    }
  }

  return { ok: true, results, replaced, failed, totalCost, totalResale };
}

function sameWagonRecipe(vehicle: VehicleState, wagonTypeIds: readonly string[]): boolean {
  if (!Array.isArray(vehicle.units)) return false;
  if (vehicle.units.length - 1 !== wagonTypeIds.length) return false;
  for (let i = 0; i < wagonTypeIds.length; i++) {
    const unit = vehicle.units[i + 1];
    if (!isRecord(unit) || unit.typeId !== wagonTypeIds[i]) return false;
  }
  return true;
}

// Run every maintain-count rule: keep up to N vehicles of a template on its route. A missing
// slot is filled by a normal buy at the rule depot when cash allows and a free bay exists.
// Each automated buy takes the full purchase price and adds one vehicle_purchase ledger entry.
export function runMaintainCount(
  state: GameState,
  options: AutoReplaceOptions = {},
): MaintainCountRunResult {
  if (!isRecord(state)) return ruleFailure('Game state is not valid.');
  if (!Array.isArray(state.vehicles)) return ruleFailure('Game state needs a vehicle list to auto-replace.');
  const optsResult = resolveOptions(options);
  if (!optsResult.ok) return ruleFailure(optsResult.error);
  const read = readBook(state);
  if (!read.ok) return ruleFailure(read.error);
  const validationErrors = validateAutoReplace(state);
  if (validationErrors.length > 0) return ruleFailure(validationErrors[0]);
  const opts = optsResult.opts;
  const rules = read.book ? [...read.book.maintain] : [];
  const results: MaintainCountOutcome[] = [];
  let bought = 0;
  let failed = 0;
  let totalCost = 0;

  for (const rule of rules) {
    if (!Array.isArray(state.routes)) return ruleFailure('Game state needs a route list.');
    const route = state.routes.find((candidate) => isRecord(candidate) && candidate.id === rule.routeId);
    if (!route) {
      results.push({ ruleId: rule.id, routeId: rule.routeId, bought: false, error: `Unknown route: ${rule.routeId}.` });
      failed++;
      continue;
    }
    const templateWagons = rule.wagonTypeIds;
    let existing = 0;
    for (const vehicle of state.vehicles) {
      if (!isRecord(vehicle)) continue;
      if (vehicle.transport !== rule.transport || vehicle.routeId !== rule.routeId) continue;
      if (vehicle.typeId !== rule.typeId) continue;
      if (rule.transport === 'train' && !sameWagonRecipe(vehicle, templateWagons)) continue;
      existing++;
    }
    const missing = rule.count - existing;
    for (let slot = 0; slot < missing; slot++) {
      const depotCheck = checkDepotFor(state, rule.depotId, rule.transport, opts);
      if (!depotCheck.ok) {
        results.push({ ruleId: rule.id, routeId: rule.routeId, bought: false, error: depotCheck.error });
        failed++;
        break;
      }
      const depot = depotCheck.depot;
      if (countVehiclesAtDepot(state, depot, null) >= opts.bays) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          error: `Depot ${depot.id} has no free bay.`,
        });
        failed++;
        break;
      }
      const buyRequest: BuyVehicleRequest = {
        transport: rule.transport,
        typeId: rule.typeId,
        depotId: rule.depotId,
        routeId: rule.routeId,
      };
      if (rule.transport === 'train') buyRequest.wagonTypeIds = [...templateWagons];
      const buyCheck = checkBuyVehicle(state, buyRequest, {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
      });
      if (!buyCheck.ok) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          cost: buyCheck.cost,
          error: buyCheck.error ?? 'Maintain-count purchase is not valid.',
        });
        failed++;
        break;
      }
      const buyResult = buyVehicle(state, buyRequest, {
        registry: opts.registry,
        fleetDepots: opts.fleetDepots,
      });
      if (!buyResult.ok || !buyResult.vehicle) {
        results.push({
          ruleId: rule.id,
          routeId: rule.routeId,
          bought: false,
          cost: buyResult.cost,
          error: buyResult.error ?? 'Maintain-count purchase failed.',
        });
        failed++;
        break;
      }
      const newVehicle = buyResult.vehicle;
      const cost = buyResult.cost ?? buyCheck.cost ?? 0;
      recordLedgerEntry(state, {
        category: 'vehicle_purchase',
        amount: -cost,
        refId: newVehicle.id,
        note: 'Maintain-count purchase',
      });
      bought++;
      totalCost += cost;
      results.push({
        ruleId: rule.id,
        routeId: rule.routeId,
        bought: true,
        vehicleId: newVehicle.id,
        cost,
      });
    }
  }

  return { ok: true, results, bought, failed, totalCost };
}

// --- Validation ---

// Check the optional `autoReplace` rule book. Returns an empty list when valid or absent;
// otherwise one message per problem. Checks IDs, triggers, target shapes, counts and depots'
// positive IDs, but not whether a type or depot exists in a registry.
export function validateAutoReplace(state: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(state)) return ['Game state must be an object.'];
  const raw = state.autoReplace;
  if (raw === undefined) return errors;
  if (!isRecord(raw)) return ['Auto-replace book must be an object.'];

  const nextId = state.nextId;
  const ids = new Set<number>();
  const checkId = (id: unknown, label: string): void => {
    if (!isPositiveInt(id)) {
      errors.push(`${label} needs a positive integer id.`);
      return;
    }
    if (ids.has(id)) {
      errors.push(`${label} repeats id ${id}.`);
      return;
    }
    ids.add(id);
    if (isPositiveInt(nextId) && id >= nextId) {
      errors.push(`${label} id must be lower than nextId ${nextId}.`);
    }
  };

  const rulesRaw = raw.rules;
  if (!Array.isArray(rulesRaw)) {
    errors.push('Auto-replace rules must be a list.');
  } else {
    if (rulesRaw.length > AUTO_REPLACE_RULES.maxRulesPerCompany) {
      errors.push(`Auto-replace rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`);
    }
    rulesRaw.forEach((rule: unknown, index: number) => {
      const label = `Auto-replace rule ${index}`;
      if (!isRecord(rule)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      checkId(rule.id, label);
      if (rule.vehicleId !== null && !isPositiveInt(rule.vehicleId)) {
        errors.push(`${label} vehicleId must be a positive integer or null.`);
      }
      if (!isTransportKind(rule.transport)) {
        errors.push(`${label} transport is not valid.`);
      }
      const trigger = parseAutoReplaceTrigger(rule.trigger);
      if (!trigger.ok) errors.push(`${label}: ${trigger.error}`);
      const shapeError = targetShapeError(rule.target);
      if (shapeError) errors.push(`${label}: ${shapeError}`);
      if (!isPositiveInt(rule.depotId)) {
        errors.push(`${label} depotId must be a positive integer.`);
      }
    });
  }

  const maintainRaw = raw.maintain;
  if (!Array.isArray(maintainRaw)) {
    errors.push('Maintain rules must be a list.');
  } else {
    if (maintainRaw.length > AUTO_REPLACE_RULES.maxRulesPerCompany) {
      errors.push(`Maintain rules are limited to ${AUTO_REPLACE_RULES.maxRulesPerCompany}.`);
    }
    maintainRaw.forEach((rule: unknown, index: number) => {
      const label = `Maintain rule ${index}`;
      if (!isRecord(rule)) {
        errors.push(`${label} must be an object.`);
        return;
      }
      checkId(rule.id, label);
      if (!isPositiveInt(rule.routeId)) {
        errors.push(`${label} routeId must be a positive integer.`);
      }
      if (!isTransportKind(rule.transport)) {
        errors.push(`${label} transport is not valid.`);
      }
      if (!isNonEmptyString(rule.typeId)) {
        errors.push(`${label} typeId must be a non-empty string.`);
      }
      if (rule.wagonTypeIds !== undefined) {
        if (!Array.isArray(rule.wagonTypeIds) || !rule.wagonTypeIds.every((id: unknown) => isNonEmptyString(id))) {
          errors.push(`${label} wagonTypeIds must be a list of type IDs.`);
        } else if (rule.transport !== undefined && rule.transport !== 'train' && rule.wagonTypeIds.length > 0) {
          errors.push(`${label} only a train template takes wagon type IDs.`);
        }
      }
      if (!isWholeNumber(rule.count) || rule.count < 1) {
        errors.push(`${label} count must be a positive whole number.`);
      } else if (rule.count > AUTO_REPLACE_RULES.maxMaintainCount) {
        errors.push(`${label} count must be at most ${AUTO_REPLACE_RULES.maxMaintainCount}.`);
      }
      if (!isPositiveInt(rule.depotId)) {
        errors.push(`${label} depotId must be a positive integer.`);
      }
    });
  }
  return errors;
}
