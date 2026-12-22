import type { VehicleEra, VehicleType } from '../../../data/vehicles/types';
import { LEDGER_NOTE_MAX } from '../../economy/ledger';
import type { GameState, LedgerEntry, TileCoord } from '../../types';
import type { VehicleRegistry } from '../../unlocks/registry';
import { FLEET_VEHICLE_REGISTRY, type BuyVehicleRequest } from '../actions';
import type {
  Depot,
  DepotKind,
  TransportKind,
  VehicleState,
} from '../types';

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

export type AutoReplaceHolder = GameState & { autoReplace?: unknown };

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

export interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  entry: TileCoord;
  tiles: TileCoord[];
}

export interface ResolvedOptions {
  registry: VehicleRegistry;
  fleetDepots: readonly Depot[] | undefined;
  bays: number;
}

export interface ParsedTarget {
  target: AutoReplaceTarget;
  leadType: VehicleType | null;
  wagonTypes: VehicleType[];
}

export interface ReplaceFailure {
  ok: false;
  error: string;
  cost?: number;
  resale?: number;
  netCost?: number;
}

export interface ReplacePlan {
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

export function fail(error: string, extra?: { cost?: number; resale?: number; netCost?: number }): ReplaceFailure {
  const failure: ReplaceFailure = { ok: false, error };
  if (extra?.cost !== undefined) failure.cost = extra.cost;
  if (extra?.resale !== undefined) failure.resale = extra.resale;
  if (extra?.netCost !== undefined) failure.netCost = extra.netCost;
  return failure;
}

// --- Small guards ---

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isAutoReplaceScope(value: unknown): value is AutoReplaceScope {
  return typeof value === 'string' && (AUTO_REPLACE_SCOPES as readonly string[]).includes(value);
}

export function clamp01(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function round6(value: number): number {
  const rounded = Math.round(value * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
}

export function isRegistryLike(value: unknown): value is VehicleRegistry {
  if (!isRecord(value)) return false;
  const byId = value.byId;
  return (
    Array.isArray(value.types) &&
    typeof byId === 'object' &&
    byId !== null &&
    typeof (byId as { get?: unknown }).get === 'function'
  );
}

export function tileEquals(a: TileCoord, b: TileCoord): boolean {
  return a.x === b.x && a.y === b.y;
}

export function isUsableTile(value: unknown): value is TileCoord {
  return isRecord(value) && isWholeNumber(value.x) && isWholeNumber(value.y);
}

// --- Option resolution ---

export function resolveOptions(options: AutoReplaceOptions): { ok: true; opts: ResolvedOptions } | ReplaceFailure {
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

export function checkStateForLedger(state: GameState): string | null {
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

export function checkNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

