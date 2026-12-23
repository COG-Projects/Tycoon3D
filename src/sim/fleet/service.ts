// Depot service, wear, reliability and breakdowns for the fleet. Plain TypeScript, no Three.js.
// Rules follow the FLT-015 fleet design (section 3.2 reliability and the section 12 amendment
// for FLT-010):
//
// - Reliability is tracked per unit: base reliability from the vehicle type times the unit's
//   condition (0..1). A train is as reliable as its weakest unit (loco or wagon).
// - Wear: a unit loses condition as it ages (elapsed ticks) and gathers mileage (elapsed tiles).
//   getUsageWear(ticks, distance) and applyVehicleWear(vehicle, ticks, distance) apply that
//   wear to each unit's condition, never below SERVICE_RULES.minCondition. The simulation can
//   call applyVehicleWear on day rollover with the day's ticks and tiles; wear changes the
//   saved unit.condition field, so it round-trips through v8 saves as it is.
// - Service: service happens at a depot of the matching kind (road depot for trucks, rail
//   depot for trains, boatyard for boats, hangar for planes). Every unit is priced on its own:
//   cost = max(minServiceCost, round(purchaseCost * repairRate * (1 - condition))), so worse
//   condition costs more. A request without unitId services every unit of the vehicle that
//   needs it and returns the full per-unit quote; a request with unitId services just that
//   unit. Service takes the total cost from GameState.money, appends one `service` ledger
//   entry with the vehicle ID as refId (ECO-001 recordServiceExpense) and sets each serviced
//   unit's condition to 1, restoring its reliability.
// - Low reliability: getBreakdownChance / getDelayChance give the daily chance of a breakdown
//   or a delay, and resolveReliabilityIncident turns a reliability plus a deterministic roll
//   into 'none', 'delay' or 'breakdown' with a delay in ticks. applyReliabilityIncident holds
//   the vehicle at the tile it is on in status `dwelling` and drops any live path. It never
//   changes vehicle.tile, so low reliability causes delays and breakdowns, never teleports.
//   runReliabilityCheck runs one deterministic daily check for the whole fleet using
//   getReliabilityRoll(seed, vehicleId, day).
// - Refused service: wrong or unknown depot, vehicle in transit (driving, live path or
//   progress), busy at a stop (dwelling, queued), already servicing or refitting, parked away
//   from the depot, already in like-new condition, unknown unit, short cash, bad note or rules,
//   malformed registry/depot/state and the legacy single-truck mirror all fail with no change.

import { flightDistance } from '../air/flight';
import { getOrientation, isOrientation } from '../../data/orientation';
import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import { LEDGER_NOTE_MAX, recordServiceExpense } from '../economy/ledger';
import { findPath } from '../pathfinding';
import { getRailGraph, type RailGraph } from '../rail/graph';
import { findTrainPath } from '../rail/path';
import { findWaterPath } from '../water/path';
import type { ActionResult, GameState, LedgerEntry, TileCoord } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import { FLEET_VEHICLE_REGISTRY } from './actions';
import { DEPOT_KIND_FOR_TRANSPORT } from './draftTypes';
import { LIVE_VEHICLE_REGISTRY, planeRange, shipDraft } from './liveMovement';
import { findTruckMirror, getLiveTruckView, syncFleetTruck } from './state';
import { getEffectiveReliability } from './stats';
import {
  isDepotKind,
  isTransportKind,
  type Depot,
  type DepotKind,
  type TransportKind,
  type VehicleState,
  type VehicleUnit,
} from './types';

export interface ServiceRules {
  // Ticks of age at which a unit loses ageWear condition (8 game years by default).
  ageWearTicks: number;
  // Tiles of mileage at which a unit loses mileageWear condition.
  mileageWearTiles: number;
  // Condition lost at the age horizon.
  ageWear: number;
  // Condition lost at the mileage horizon.
  mileageWear: number;
  // Normal wear never lowers condition below this floor.
  minCondition: number;
  // Share of the unit purchase cost charged to restore it from condition 0 to 1.
  repairRate: number;
  // Smallest whole-dollar service charge for a unit that needs service.
  minServiceCost: number;
  // Daily breakdown chance = (1 - reliability) * breakdownChanceScale.
  breakdownChanceScale: number;
  // Daily delay chance = (1 - reliability) * delayChanceScale.
  delayChanceScale: number;
  // Delay length at reliability 0, in ticks (scaled down by reliability):
  // delay = max(1, round(delayBaseTicks * (1 - reliability))).
  delayBaseTicks: number;
  // Breakdown hold length at reliability 0, in ticks, with the same scaling.
  breakdownBaseTicks: number;
}

export const SERVICE_RULES: Readonly<ServiceRules> = {
  ageWearTicks: SETTINGS.ticksPerDay * 365 * 8,
  mileageWearTiles: 8_000,
  ageWear: 0.25,
  mileageWear: 0.35,
  minCondition: 0.05,
  repairRate: 0.06,
  minServiceCost: 20,
  breakdownChanceScale: 0.25,
  delayChanceScale: 0.5,
  delayBaseTicks: 6,
  breakdownBaseTicks: 18,
};

// Alert shown on a broken-down vehicle until depot service clears it.
export const BREAKDOWN_ALERT = 'Breakdown: needs service';

export interface ServiceOptions {
  // Vehicle type registry. Default: FLEET_VEHICLE_REGISTRY (trucks and rail).
  registry?: VehicleRegistry;
  // Extra depots with kinds for rail depots, hangars and boatyards. Legacy GameState.depots
  // entries are always road depots. When an ID is in both lists, this list wins.
  fleetDepots?: readonly Depot[];
  // Partial override of SERVICE_RULES for tuning.
  rules?: Partial<ServiceRules>;
}

export interface ServiceVehicleRequest {
  vehicleId: number;
  depotId: number;
  // Optional single unit to service. Missing services every unit of the vehicle that needs it.
  unitId?: number;
  // Optional ledger note for the service expense.
  note?: string;
}

export interface ServiceUnitQuote {
  unitId: number;
  typeId: string;
  // Condition before service, 0..1.
  condition: number;
  // Whole dollars for this unit. 0 when the unit is already at condition 1.
  cost: number;
}

export interface ServiceQuote {
  vehicleId: number;
  depotId: number;
  transport: TransportKind;
  // One entry per selected unit (every unit when unitId is missing).
  units: ServiceUnitQuote[];
  // Sum of the unit costs in whole dollars.
  cost: number;
}

export interface ServiceActionResult extends ActionResult {
  // Per-unit preview. Set on valid checks and on a successful service.
  quote?: ServiceQuote;
  // Ledger line appended by serviceVehicle.
  entry?: LedgerEntry;
  // Total cost in whole dollars. Also set when the funds are short.
  cost?: number;
}

export interface UnitWearChange {
  unitId: number;
  typeId: string;
  conditionBefore: number;
  conditionAfter: number;
  // Condition actually lost after the wear floor.
  wear: number;
}

export type ReliabilityIncidentKind = 'none' | 'delay' | 'breakdown';

export interface ReliabilityIncident {
  kind: ReliabilityIncidentKind;
  // Ticks the vehicle is held at its current tile. 0 for 'none'.
  delayTicks: number;
}

export interface ReliabilityApplyResult extends ActionResult {
  // True when the vehicle changed.
  changed: boolean;
  // The vehicle tile after applying the incident. An incident never moves the vehicle.
  tile: TileCoord;
}

export interface ReliabilityCheckEntry {
  vehicleId: number;
  // Vehicle reliability 0..1 (weakest unit).
  reliability: number;
  roll: number;
  kind: ReliabilityIncidentKind;
  delayTicks: number;
  // True when the incident changed the vehicle.
  applied: boolean;
}

export interface ReliabilityCheckResult {
  day: number;
  checks: ReliabilityCheckEntry[];
  // Applied breakdowns and delays in this check.
  breakdowns: number;
  delays: number;
}

interface ResolvedDepot {
  id: number;
  kind: DepotKind;
  tile: TileCoord;
  entry: TileCoord;
  tiles: TileCoord[];
}

interface ServicePlan {
  ok: true;
  vehicle: VehicleState;
  depot: ResolvedDepot;
  transport: TransportKind;
  quote: ServiceQuote;
  note: string | undefined;
}

interface ServiceFailure {
  ok: false;
  error: string;
  cost?: number;
}

type ServicePlanResult = ServicePlan | ServiceFailure;

function fail(error: string, extra?: { cost?: number }): ServiceFailure {
  return { ok: false, error, ...extra };
}

// --- Small guards ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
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

// --- Rules ---

interface RulesResult {
  ok: boolean;
  rules: ServiceRules;
  error?: string;
}

function resolveRules(options: ServiceOptions = {}): RulesResult {
  const custom: unknown = options.rules;
  if (custom !== undefined && !isRecord(custom)) {
    return { ok: false, rules: { ...SERVICE_RULES }, error: 'Service rules must be an object.' };
  }
  const raw = { ...SERVICE_RULES, ...(isRecord(custom) ? custom : {}) } as Record<string, unknown>;
  const num = (key: keyof ServiceRules): unknown => raw[key];
  const fields = Object.keys(SERVICE_RULES) as Array<keyof ServiceRules>;
  for (const field of fields) {
    if (!isFiniteNumber(num(field))) {
      return {
        ok: false,
        rules: { ...SERVICE_RULES },
        error: `Service rules ${field} must be a finite number.`,
      };
    }
  }
  const ageWearTicks = raw.ageWearTicks as number;
  const mileageWearTiles = raw.mileageWearTiles as number;
  if (ageWearTicks <= 0) {
    return { ok: false, rules: { ...SERVICE_RULES }, error: 'Service rules ageWearTicks must be a positive number.' };
  }
  if (mileageWearTiles <= 0) {
    return { ok: false, rules: { ...SERVICE_RULES }, error: 'Service rules mileageWearTiles must be a positive number.' };
  }
  for (const field of ['ageWear', 'mileageWear', 'minCondition', 'repairRate', 'breakdownChanceScale', 'delayChanceScale'] as const) {
    const value = raw[field] as number;
    if (value < 0 || value > 1) {
      return { ok: false, rules: { ...SERVICE_RULES }, error: `Service rules ${field} must be between 0 and 1.` };
    }
  }
  const minServiceCost = raw.minServiceCost as number;
  if (!isWholeNumber(minServiceCost) || minServiceCost < 0) {
    return {
      ok: false,
      rules: { ...SERVICE_RULES },
      error: 'Service rules minServiceCost must be a non-negative whole number.',
    };
  }
  for (const field of ['delayBaseTicks', 'breakdownBaseTicks'] as const) {
    const value = raw[field] as number;
    if (!isWholeNumber(value) || value < 1) {
      return {
        ok: false,
        rules: { ...SERVICE_RULES },
        error: `Service rules ${field} must be a positive whole number.`,
      };
    }
  }
  return { ok: true, rules: raw as unknown as ServiceRules };
}

function resolveOptionRules(options: ServiceOptions = {}): { ok: true; rules: ServiceRules } | { ok: false; error: string } {
  const resolved = resolveRules(options);
  if (!resolved.ok) return { ok: false, error: resolved.error ?? 'Service rules are not valid.' };
  return { ok: true, rules: resolved.rules };
}

function resolveRegistry(
  options: ServiceOptions = {},
): { ok: true; registry: VehicleRegistry } | { ok: false; error: string } {
  if (options.registry === undefined) return { ok: true, registry: FLEET_VEHICLE_REGISTRY };
  if (!isRegistryLike(options.registry)) return { ok: false, error: 'Service registry is not valid.' };
  return { ok: true, registry: options.registry };
}

// --- Wear ---

// Condition lost by a unit for elapsed ticks of age and tiles of mileage. Non-finite and
// negative inputs count as 0; the result stays between 0 and 1.
export function getUsageWear(
  ticks: number,
  distance: number,
  rules: ServiceRules = SERVICE_RULES,
): number {
  const ageTicks = isFiniteNumber(ticks) && ticks > 0 ? ticks : 0;
  const tiles = isFiniteNumber(distance) && distance > 0 ? distance : 0;
  const wear =
    (ageTicks / rules.ageWearTicks) * rules.ageWear +
    (tiles / rules.mileageWearTiles) * rules.mileageWear;
  return round6(Math.min(1, Math.max(0, wear)));
}

// Total wear a unit would have from its saved ageTicks and mileage if it was never serviced.
// Pure: no state or unit is changed.
export function getAgeMileageWear(
  unit: Pick<VehicleUnit, 'ageTicks' | 'mileage'>,
  rules: ServiceRules = SERVICE_RULES,
): number {
  if (!isRecord(unit)) return 0;
  return getUsageWear(unit.ageTicks, unit.mileage, rules);
}

// Reduce one unit's condition for elapsed age ticks and mileage tiles. Condition never drops
// below SERVICE_RULES.minCondition. Returns the before/after condition and the wear applied.
export function wearUnit(
  unit: VehicleUnit,
  ticks: number,
  distance: number,
  rules: ServiceRules = SERVICE_RULES,
): UnitWearChange {
  if (!isRecord(unit) || !isFiniteNumber(unit.condition)) {
    throw new Error('Vehicle unit is not valid.');
  }
  const before = round6(clamp01(unit.condition));
  const wear = getUsageWear(ticks, distance, rules);
  const after = round6(Math.max(clamp01(rules.minCondition), before - wear));
  unit.condition = after;
  return {
    unitId: unit.id,
    typeId: unit.typeId,
    conditionBefore: before,
    conditionAfter: after,
    wear: round6(before - after),
  };
}

// Apply elapsed age ticks and mileage tiles to every unit of a vehicle. Each unit loses
// condition on its own, so a train's loco and wagons wear separately.
export function applyVehicleWear(
  vehicle: Pick<VehicleState, 'units'>,
  ticks: number,
  distance: number,
  rules: ServiceRules = SERVICE_RULES,
): UnitWearChange[] {
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units)) {
    throw new Error('Vehicle units must be a list.');
  }
  return vehicle.units.map((unit) => wearUnit(unit, ticks, distance, rules));
}

// --- Reliability ---

// Reliability of one unit: base reliability from its type times condition 0..1.
export function getUnitReliability(unit: Pick<VehicleUnit, 'condition'>, type: VehicleType): number {
  return getEffectiveReliability(type, unit.condition);
}

// Vehicle reliability 0..1: the weakest unit (loco, wagons, or the single unit). A missing
// unit type throws.
export function getVehicleReliability(
  vehicle: Pick<VehicleState, 'units'>,
  registry: VehicleRegistry = FLEET_VEHICLE_REGISTRY,
): number {
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units) || vehicle.units.length === 0) {
    throw new Error('Vehicle has no units.');
  }
  let reliability = 1;
  for (const unit of vehicle.units) {
    if (!isRecord(unit) || !isNonEmptyString(unit.typeId)) {
      throw new Error('Vehicle unit needs a type ID.');
    }
    const type = registry.byId.get(unit.typeId);
    if (!type) throw new Error(`Unknown vehicle type: ${unit.typeId}.`);
    reliability = Math.min(reliability, getUnitReliability(unit, type));
  }
  return reliability;
}

// Daily chance of a breakdown for a reliability 0..1. Full reliability never breaks down.
export function getBreakdownChance(
  reliability: number,
  rules: ServiceRules = SERVICE_RULES,
): number {
  const r = clamp01(reliability);
  return round6(clamp01((1 - r) * rules.breakdownChanceScale));
}

// Daily chance of a delay for a reliability 0..1. Full reliability never gets delayed.
export function getDelayChance(
  reliability: number,
  rules: ServiceRules = SERVICE_RULES,
): number {
  const r = clamp01(reliability);
  return round6(clamp01((1 - r) * rules.delayChanceScale));
}

// Whole ticks an incident holds a vehicle for a reliability 0..1. 'none' is 0 ticks.
export function getIncidentDelayTicks(
  reliability: number,
  kind: ReliabilityIncidentKind,
  rules: ServiceRules = SERVICE_RULES,
): number {
  if (kind === 'none') return 0;
  const r = clamp01(reliability);
  const base = kind === 'breakdown' ? rules.breakdownBaseTicks : rules.delayBaseTicks;
  return Math.max(1, Math.round(base * (1 - r)));
}

// Decide what happens on a reliability check from a deterministic roll in [0, 1).
// Roll < breakdown chance gives a breakdown; roll < breakdown + delay chance gives a delay;
// anything else is 'none'. Rolls outside [0, 1) clamp; non-finite rolls count as 1 (none).
export function resolveReliabilityIncident(
  reliability: number,
  roll: number,
  rules: ServiceRules = SERVICE_RULES,
): ReliabilityIncident {
  const normalized = isFiniteNumber(roll) ? Math.min(1, Math.max(0, roll)) : 1;
  const breakdown = getBreakdownChance(reliability, rules);
  const delay = getDelayChance(reliability, rules);
  if (normalized < breakdown) {
    return { kind: 'breakdown', delayTicks: getIncidentDelayTicks(reliability, 'breakdown', rules) };
  }
  if (normalized < Math.min(1, breakdown + delay)) {
    return { kind: 'delay', delayTicks: getIncidentDelayTicks(reliability, 'delay', rules) };
  }
  return { kind: 'none', delayTicks: 0 };
}

// Deterministic roll in [0, 1) for one vehicle on one game day. The same seed, vehicle ID and
// day always give the same roll, so reliability checks repeat after a save and load.
export function getReliabilityRoll(seed: number, vehicleId: number, day: number): number {
  const s = isFiniteNumber(seed) ? Math.trunc(seed) >>> 0 : 0;
  const v = isFiniteNumber(vehicleId) ? Math.trunc(vehicleId) >>> 0 : 0;
  const d = isFiniteNumber(day) ? Math.trunc(day) >>> 0 : 0;
  let h = (s ^ Math.imul(v, 0x9e3779b1) ^ Math.imul(d + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

// Apply a delay or breakdown to a vehicle without moving it. The vehicle stays on its current
// tile, drops any live path and waits in `dwelling` status for delayTicks ticks. A breakdown
// sets the breakdown alert and uses its own delay; a delay extends an existing dwell.
export function applyReliabilityIncident(
  vehicle: VehicleState,
  incident: ReliabilityIncident,
): ReliabilityApplyResult {
  const fallbackTile: TileCoord = isRecord(vehicle) && isUsableTile(vehicle.tile)
    ? { x: vehicle.tile.x, y: vehicle.tile.y }
    : { x: 0, y: 0 };
  if (!isRecord(vehicle)) {
    return { ok: false, error: 'Vehicle is not valid.', changed: false, tile: fallbackTile };
  }
  const tile: TileCoord = { x: vehicle.tile.x, y: vehicle.tile.y };
  const raw: unknown = incident;
  if (
    !isRecord(raw) ||
    (raw.kind !== 'none' && raw.kind !== 'delay' && raw.kind !== 'breakdown')
  ) {
    return { ok: false, error: 'Reliability incident is not valid.', changed: false, tile };
  }
  if (raw.kind === 'none') return { ok: true, changed: false, tile };
  if (!isWholeNumber(raw.delayTicks) || raw.delayTicks < 1) {
    return {
      ok: false,
      error: 'Incident delay must be a positive whole number of ticks.',
      changed: false,
      tile,
    };
  }
  // Vehicles in a depot job, paused by the player or sold are left alone. A paused vehicle
  // stays paused, so a reliability roll can never move it back onto the road.
  if (vehicle.status === 'servicing' || vehicle.status === 'paused' || vehicle.status === 'sold') {
    return { ok: true, changed: false, tile };
  }
  const delayTicks = raw.delayTicks;
  if (raw.kind === 'breakdown') {
    vehicle.status = 'dwelling';
    vehicle.path = [];
    vehicle.pathIndex = 0;
    vehicle.progress = 0;
    vehicle.dwellTicks = delayTicks;
    vehicle.dwellReason = 'dwell';
    vehicle.alert = BREAKDOWN_ALERT;
  } else {
    const wasDwelling = vehicle.status === 'dwelling';
    const dwellReason = wasDwelling && vehicle.dwellReason !== null ? vehicle.dwellReason : 'dwell';
    const extra = wasDwelling ? Math.max(0, Math.trunc(vehicle.dwellTicks)) : 0;
    vehicle.status = 'dwelling';
    vehicle.path = [];
    vehicle.pathIndex = 0;
    vehicle.progress = 0;
    vehicle.dwellTicks = extra + delayTicks;
    vehicle.dwellReason = dwellReason;
  }
  // vehicle.tile is never changed: an incident never teleports the vehicle.
  if (!tileEquals(vehicle.tile, tile)) {
    // Defensive guard for corrupt vehicle data: put the tile back where it was.
    vehicle.tile = { x: tile.x, y: tile.y };
  }
  return { ok: true, changed: true, tile: { x: tile.x, y: tile.y } };
}

// Run one deterministic reliability check for every vehicle in the fleet on a game day.
// Each vehicle rolls getReliabilityRoll(seed, vehicleId, day) against its current reliability.
// Incidents are applied in place: vehicles hold at their current tile for a delay or breakdown.
export function runReliabilityCheck(
  state: GameState,
  day: number = state.day,
  options: ServiceOptions = {},
): ReliabilityCheckResult {
  if (!isWholeNumber(day) || day < 0) {
    throw new Error('Game day must be a non-negative whole number to check reliability.');
  }
  const rulesResult = resolveOptionRules(options);
  if (!rulesResult.ok) throw new Error(rulesResult.error);
  const registryResult = resolveRegistry(options);
  if (!registryResult.ok) throw new Error(registryResult.error);
  const rules = rulesResult.rules;
  const registry = registryResult.registry;
  const seed = isFiniteNumber(state.seed) ? state.seed : 0;
  const result: ReliabilityCheckResult = { day, checks: [], breakdowns: 0, delays: 0 };
  for (const vehicle of state.vehicles) {
    if (!isRecord(vehicle)) continue;
    const reliability = getVehicleReliability(vehicle, registry);
    const roll = getReliabilityRoll(seed, vehicle.id, day);
    const incident = resolveReliabilityIncident(reliability, roll, rules);
    const applied = applyReliabilityIncident(vehicle, incident);
    const entry: ReliabilityCheckEntry = {
      vehicleId: vehicle.id,
      reliability,
      roll,
      kind: incident.kind,
      delayTicks: incident.delayTicks,
      applied: applied.changed,
    };
    result.checks.push(entry);
    if (entry.applied && incident.kind === 'breakdown') result.breakdowns++;
    if (entry.applied && incident.kind === 'delay') result.delays++;
  }
  return result;
}

// --- Service pricing ---

// Whole-dollar cost to restore one unit to condition 1. A unit already at condition 1 costs 0.
export function getUnitServiceCost(
  type: VehicleType,
  condition: number,
  rules: ServiceRules = SERVICE_RULES,
): number {
  const c = clamp01(condition);
  if (c >= 1) return 0;
  const raw = type.purchaseCost * rules.repairRate * (1 - c);
  const minimum = Math.max(1, Math.round(rules.minServiceCost));
  if (!isFiniteNumber(raw) || raw <= 0) return minimum;
  return Math.max(minimum, Math.round(raw + 1e-9));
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

function resolveDepot(
  game: GameState,
  depotId: number,
  options: ServiceOptions,
): ResolvedDepot | null {
  const extra = options.fleetDepots;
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
  const legacy = game.depots.find((depot) => depot.id === depotId);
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
  game: GameState,
  depotId: unknown,
  transport: TransportKind,
  options: ServiceOptions,
): { ok: true; depot: ResolvedDepot } | { ok: false; error: string } {
  const needed = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isPositiveInt(depotId)) {
    return { ok: false, error: `Servicing a ${transport} needs a ${needed}.` };
  }
  const depot = resolveDepot(game, depotId, options);
  if (!depot) return { ok: false, error: `Unknown depot: ${depotId}.` };
  if (depot.kind !== needed) {
    return {
      ok: false,
      error: `Servicing a ${transport} needs a ${needed}; depot ${depotId} is a ${depot.kind}.`,
    };
  }
  return { ok: true, depot };
}

function isAtDepot(vehicle: VehicleState, depot: ResolvedDepot): boolean {
  if (!isUsableTile(vehicle.tile)) return false;
  if (tileEquals(vehicle.tile, depot.tile)) return true;
  if (tileEquals(vehicle.tile, depot.entry)) return true;
  return depot.tiles.some((tile) => tileEquals(vehicle.tile, tile));
}

// --- Planning ---

function checkNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

function checkStateReady(state: GameState): string | null {
  if (!Array.isArray(state.ledger)) return 'Game state needs a ledger list to record a service.';
  if (!isWholeNumber(state.day) || state.day < 0) {
    return 'Game day must be a non-negative integer to record a ledger entry.';
  }
  if (!isPositiveInt(state.nextId)) {
    return 'Game nextId must be a positive integer to record a ledger entry.';
  }
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    return 'Game cash must be a finite number to record a cash entry.';
  }
  return null;
}

function planService(
  game: GameState,
  request: ServiceVehicleRequest,
  options: ServiceOptions,
): ServicePlanResult {
  // Repair the legacy truck mirror first so checks and actions see the same fleet.
  syncFleetTruck(game);
  const raw: unknown = request;
  if (!isRecord(raw)) return fail('Service request must be an object.');
  if (!isPositiveInt(raw.vehicleId)) return fail('Vehicle ID must be a positive integer.');
  const vehicle = game.vehicles.find((v) => isRecord(v) && v.id === raw.vehicleId);
  if (!vehicle) return fail(`Unknown vehicle: ${raw.vehicleId}.`);

  const noteError = checkNote(raw.note);
  if (noteError) return fail(noteError);

  const stateError = checkStateReady(game);
  if (stateError) return fail(stateError);

  const registryResult = resolveRegistry(options);
  if (!registryResult.ok) return fail(registryResult.error);
  const registry = registryResult.registry;

  const rulesResult = resolveOptionRules(options);
  if (!rulesResult.ok) return fail(rulesResult.error);
  const rules = rulesResult.rules;

  const transport = vehicle.transport;
  const depotCheck = checkDepotFor(game, raw.depotId, transport, options);
  if (!depotCheck.ok) return depotCheck;
  const depot = depotCheck.depot;

  if (getLiveTruckView(game) !== null) {
    const mirror = findTruckMirror(game);
    if (mirror !== null && mirror.id === vehicle.id) {
      return fail('The legacy truck cannot be serviced; sell it and buy a fleet truck.');
    }
  }

  const status = vehicle.status;
  if (status === 'driving' || vehicle.path.length > 0 || vehicle.progress > 0) {
    return fail(`Vehicle ${vehicle.name} is in transit and cannot be serviced.`);
  }
  if (status === 'servicing') {
    return fail(`Vehicle ${vehicle.name} is already being serviced or refitted.`);
  }
  if (status === 'dwelling' || status === 'queued') {
    return fail(`Vehicle ${vehicle.name} is busy at a stop and cannot be serviced.`);
  }
  if (status !== 'idle' && status !== 'paused' && status !== 'waitingForRoute') {
    return fail(`Vehicle ${vehicle.name} cannot be serviced while ${status}.`);
  }
  if (!isAtDepot(vehicle, depot)) {
    return fail(`Vehicle ${vehicle.name} must be parked at depot ${depot.id} to be serviced.`);
  }

  const units = vehicle.units;
  if (!Array.isArray(units) || units.length === 0) {
    return fail('Vehicle has no units to service.');
  }

  let selected: VehicleUnit[];
  let wholeVehicle = false;
  if (raw.unitId !== undefined) {
    if (!isPositiveInt(raw.unitId)) return fail('Unit ID must be a positive integer.');
    const unit = units.find((candidate) => isRecord(candidate) && candidate.id === raw.unitId);
    if (!unit) return fail(`Unknown unit: ${raw.unitId}.`);
    selected = [unit];
  } else {
    wholeVehicle = true;
    selected = units;
  }

  const quotedUnits: ServiceUnitQuote[] = [];
  let total = 0;
  for (const unit of selected) {
    if (!isRecord(unit) || !isPositiveInt(unit.id) || !isNonEmptyString(unit.typeId)) {
      return fail('Vehicle unit is not valid.');
    }
    const type = registry.byId.get(unit.typeId);
    if (!type) return fail(`Unknown vehicle type: ${unit.typeId}.`);
    const condition = round6(clamp01(unit.condition));
    const cost = getUnitServiceCost(type, condition, rules);
    quotedUnits.push({ unitId: unit.id, typeId: unit.typeId, condition, cost });
    total += cost;
  }

  if (total <= 0) {
    if (!wholeVehicle) {
      return fail(`Unit ${selected[0].id} is already in like-new condition.`);
    }
    return fail(`Vehicle ${vehicle.name} is already in like-new condition.`);
  }
  if (game.money < total) return fail('Not enough money for service.', { cost: total });

  return {
    ok: true,
    vehicle,
    depot,
    transport,
    quote: {
      vehicleId: vehicle.id,
      depotId: depot.id,
      transport,
      units: quotedUnits,
      cost: total,
    },
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

function toQuote(plan: ServicePlan): ServiceQuote {
  return {
    vehicleId: plan.quote.vehicleId,
    depotId: plan.quote.depotId,
    transport: plan.quote.transport,
    units: plan.quote.units.map((unit) => ({ ...unit })),
    cost: plan.quote.cost,
  };
}

// --- Actions ---

// Check a service request without changing cash, units or the ledger. Returns the per-unit
// quote and total cost when the vehicle can be serviced at the depot.
export function checkServiceVehicle(
  game: GameState,
  request: ServiceVehicleRequest,
  options: ServiceOptions = {},
): ServiceActionResult {
  const plan = planService(game, request, options);
  if (!plan.ok) return plan;
  const quote = toQuote(plan);
  return { ok: true, quote, cost: quote.cost };
}

// Service a vehicle at a depot of the matching kind. Takes the total cost from
// GameState.money, appends one `service` ledger entry with the vehicle ID as refId, restores
// the condition of every serviced unit to 1 and clears a breakdown alert. With unitId only
// that unit is serviced. Failed calls change nothing.
export function serviceVehicle(
  game: GameState,
  request: ServiceVehicleRequest,
  options: ServiceOptions = {},
): ServiceActionResult {
  const plan = planService(game, request, options);
  if (!plan.ok) return plan;
  const quote = toQuote(plan);
  let entry: LedgerEntry;
  try {
    entry = recordServiceExpense(game, {
      amount: quote.cost,
      refId: plan.vehicle.id,
      note: plan.note,
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const servicedIds = new Set(quote.units.filter((unit) => unit.cost > 0).map((unit) => unit.unitId));
  for (const unit of plan.vehicle.units) {
    if (!isRecord(unit) || !servicedIds.has(unit.id)) continue;
    unit.condition = 1;
  }
  if (plan.vehicle.alert === BREAKDOWN_ALERT) plan.vehicle.alert = null;
  return { ok: true, quote, entry, cost: quote.cost };
}

// --- Live service interval helpers ---

// Weakest unit condition 0..1 at or below which a vehicle is past its service threshold.
export const SERVICE_THRESHOLD = 0.5;

export interface ServiceThresholdOptions {
  // Lowest unit condition at or below which service is due. Default SERVICE_THRESHOLD.
  threshold?: number;
}

export interface ServiceThresholdStatus {
  vehicleId: number;
  // Weakest unit condition 0..1, or null when the vehicle has no usable unit.
  condition: number | null;
  // Condition at or below which service is due.
  threshold: number;
  // True when the vehicle is in the fleet and its weakest unit is at or below the threshold.
  due: boolean;
  // IDs of units at or below the threshold, in unit order. Empty when service is not due.
  dueUnitIds: number[];
}

function resolveServiceThreshold(options: ServiceThresholdOptions = {}): number {
  const raw: unknown = isRecord(options) ? options.threshold : undefined;
  if (raw === undefined) return SERVICE_THRESHOLD;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new Error('Service threshold must be between 0 and 1.');
  }
  return raw;
}

// Report whether a vehicle is past its service threshold. The weakest unit decides and only
// units at or below the threshold count as due. Sold vehicles and malformed units are never
// due. Pure: nothing is changed.
export function getServiceThresholdStatus(
  vehicle: Pick<VehicleState, 'id' | 'units' | 'status'>,
  options: ServiceThresholdOptions = {},
): ServiceThresholdStatus {
  const threshold = resolveServiceThreshold(options);
  const vehicleId = isRecord(vehicle) && isPositiveInt(vehicle.id) ? vehicle.id : 0;
  if (!isRecord(vehicle) || !Array.isArray(vehicle.units)) {
    return { vehicleId, condition: null, threshold, due: false, dueUnitIds: [] };
  }
  let condition: number | null = null;
  const dueUnits: number[] = [];
  for (const unit of vehicle.units) {
    if (!isRecord(unit) || !isFiniteNumber(unit.condition)) continue;
    const value = round6(clamp01(unit.condition));
    if (condition === null || value < condition) condition = value;
    if (value <= threshold && isPositiveInt(unit.id)) dueUnits.push(unit.id);
  }
  const due = vehicle.status !== 'sold' && condition !== null && condition <= threshold;
  return { vehicleId, condition, threshold, due, dueUnitIds: due ? dueUnits : [] };
}

// True when the vehicle is past its service threshold. Pure.
export function isPastServiceThreshold(
  vehicle: Pick<VehicleState, 'id' | 'units' | 'status'>,
  options: ServiceThresholdOptions = {},
): boolean {
  return getServiceThresholdStatus(vehicle, options).due;
}

export interface ServiceResetUnit {
  unitId: number;
  typeId: string;
  conditionBefore: number;
  // Depot service restores every unit to like-new condition 1.
  conditionAfter: 1;
}

export interface ServiceReset {
  vehicleId: number;
  // One entry per usable unit, in unit order.
  units: ServiceResetUnit[];
  // Weakest unit condition before the reset 0..1, or null when there is no usable unit.
  minConditionBefore: number | null;
  // Weakest unit condition after the reset: 1 with a usable unit, else null.
  minConditionAfter: number | null;
  // Alert before and after the reset. Only BREAKDOWN_ALERT is cleared; other alerts stay.
  alertBefore: string | null;
  alertAfter: string | null;
  // True when the reset changes a unit condition or clears a breakdown alert.
  changed: boolean;
}

// What a depot service reset changes on a vehicle: every unit goes back to condition 1 and a
// breakdown alert is cleared. Pure: nothing is changed. Malformed vehicles and units are ignored.
export function getServiceReset(
  vehicle: Pick<VehicleState, 'id' | 'units' | 'alert'>,
): ServiceReset {
  const vehicleId = isRecord(vehicle) && isPositiveInt(vehicle.id) ? vehicle.id : 0;
  const units: ServiceResetUnit[] = [];
  if (isRecord(vehicle) && Array.isArray(vehicle.units)) {
    for (const unit of vehicle.units) {
      if (!isRecord(unit) || !isPositiveInt(unit.id) || !isNonEmptyString(unit.typeId)) continue;
      if (!isFiniteNumber(unit.condition)) continue;
      units.push({
        unitId: unit.id,
        typeId: unit.typeId,
        conditionBefore: round6(clamp01(unit.condition)),
        conditionAfter: 1,
      });
    }
  }
  const alertBefore = isRecord(vehicle) && typeof vehicle.alert === 'string' ? vehicle.alert : null;
  const clearsAlert = alertBefore === BREAKDOWN_ALERT;
  let minConditionBefore: number | null = null;
  for (const unit of units) {
    if (minConditionBefore === null || unit.conditionBefore < minConditionBefore) {
      minConditionBefore = unit.conditionBefore;
    }
  }
  return {
    vehicleId,
    units,
    minConditionBefore,
    minConditionAfter: units.length > 0 ? 1 : null,
    alertBefore,
    alertAfter: clearsAlert ? null : alertBefore,
    changed: clearsAlert || units.some((unit) => unit.conditionBefore < 1),
  };
}

// Apply the service reset to a vehicle in place: units below condition 1 are restored to 1 and
// a breakdown alert is cleared. Cash and the ledger are not touched (serviceVehicle charges and
// resets a parked vehicle). Returns the reset data.
export function applyServiceReset(vehicle: VehicleState): ServiceReset {
  const reset = getServiceReset(vehicle);
  if (!isRecord(vehicle)) return reset;
  if (Array.isArray(vehicle.units)) {
    for (const unit of vehicle.units) {
      if (!isRecord(unit) || !isPositiveInt(unit.id) || !isFiniteNumber(unit.condition)) continue;
      if (clamp01(unit.condition) < 1) unit.condition = 1;
    }
  }
  if (vehicle.alert === BREAKDOWN_ALERT) vehicle.alert = null;
  return reset;
}

export type ServiceDepotMissingDetail = 'missing' | 'unreachable' | 'invalid';

export interface NearestServiceDepotOptions {
  // Extra depots with kinds for rail depots, boatyards and hangars. Legacy GameState.depots
  // entries are always road depots. Live depot records in the state (railDepots, docks and
  // airports) are read as well. When an ID repeats, the first depot wins.
  fleetDepots?: readonly Depot[];
}

export interface ServiceDepotFound {
  ok: true;
  vehicleId: number;
  transport: TransportKind;
  depot: Depot;
  // Tile the vehicle drives to: road entry in front of a road depot, adjacent track tile for a
  // rail depot, water berth for a boatyard, tile in front of a hangar for planes.
  entryTile: TileCoord;
  // Shortest reachable route length in tiles. 0 when the vehicle is already at the depot.
  // Planes use straight-line flight distance in tiles.
  distance: number;
}

export interface ServiceDepotMissing {
  ok: false;
  vehicleId: number;
  transport: TransportKind | null;
  // Clear code for callers: no reachable depot of the right kind for this vehicle.
  reason: 'no_depot';
  // 'missing' = no depot of the kind exists; 'unreachable' = depots exist but none can be
  // reached; 'invalid' = vehicle or state data is incomplete.
  detail: ServiceDepotMissingDetail;
  error: string;
}

export type ServiceDepotResult = ServiceDepotFound | ServiceDepotMissing;

interface ServiceDepotCandidate {
  depot: Depot;
  entryTile: TileCoord;
}

function copyTileCoord(tile: TileCoord): TileCoord {
  return { x: tile.x, y: tile.y };
}

function tileInBounds(tile: TileCoord, mapSize: number): boolean {
  return (
    Number.isInteger(mapSize) &&
    mapSize > 0 &&
    tile.x >= 0 &&
    tile.y >= 0 &&
    tile.x < mapSize &&
    tile.y < mapSize
  );
}

function serviceVehicleLabel(vehicle: unknown): string {
  if (isRecord(vehicle)) {
    if (isNonEmptyString(vehicle.name)) return vehicle.name;
    if (isPositiveInt(vehicle.id)) return `vehicle ${vehicle.id}`;
  }
  return 'vehicle';
}

function readDepotTileList(value: unknown, anchor: TileCoord): TileCoord[] {
  const tiles: TileCoord[] = [copyTileCoord(anchor)];
  if (!Array.isArray(value)) return tiles;
  for (const raw of value) {
    if (!isUsableTile(raw)) continue;
    const copy = copyTileCoord(raw);
    if (!tiles.some((tile) => tileEquals(tile, copy))) tiles.push(copy);
  }
  return tiles;
}

// Depots the nearest-depot search can use: option extras first, then legacy road depots, then
// the live rail, dock and airport records. Invalid entries are skipped.
function collectServiceDepots(
  state: GameState,
  options: NearestServiceDepotOptions,
): ServiceDepotCandidate[] {
  const candidates: ServiceDepotCandidate[] = [];
  const seenIds = new Set<number>();
  const push = (depot: Depot, entry: TileCoord): void => {
    if (seenIds.has(depot.id)) return;
    seenIds.add(depot.id);
    candidates.push({ depot, entryTile: copyTileCoord(entry) });
  };
  const extras = isRecord(options) ? options.fleetDepots : undefined;
  if (Array.isArray(extras)) {
    for (const raw of extras) {
      if (!isUsableFleetDepot(raw)) continue;
      const tile = copyTileCoord(raw.tile);
      push(
        {
          id: raw.id,
          kind: raw.kind,
          tile,
          orientation: raw.orientation,
          tiles: collectDepotTiles(raw, tile),
        },
        entryTile(tile, raw.orientation),
      );
    }
  }
  if (Array.isArray(state.depots)) {
    for (const raw of state.depots) {
      if (
        !isRecord(raw) ||
        !isPositiveInt(raw.id) ||
        !isUsableTile(raw.tile) ||
        !isOrientation(raw.orientation)
      ) {
        continue;
      }
      const tile = copyTileCoord(raw.tile);
      push(
        {
          id: raw.id,
          kind: 'road_depot',
          tile,
          orientation: raw.orientation,
          tiles: [copyTileCoord(tile)],
        },
        entryTile(tile, raw.orientation),
      );
    }
  }
  const railState = state.railDepots;
  if (isRecord(railState) && Array.isArray(railState.depots)) {
    for (const raw of railState.depots) {
      if (!isRecord(raw) || !isPositiveInt(raw.id) || !isUsableTile(raw.tile)) continue;
      const tile = copyTileCoord(raw.tile);
      let entry = copyTileCoord(tile);
      if (Array.isArray(raw.trackTiles)) {
        for (const point of raw.trackTiles) {
          if (!isUsableTile(point)) continue;
          entry = copyTileCoord(point);
          break;
        }
      }
      push(
        {
          id: raw.id,
          kind: 'rail_depot',
          tile,
          orientation: 0,
          tiles: readDepotTileList(raw.tiles, tile),
        },
        entry,
      );
    }
  }
  const docksState = state.docks;
  if (isRecord(docksState) && Array.isArray(docksState.docks)) {
    for (const raw of docksState.docks) {
      if (
        !isRecord(raw) ||
        raw.kind !== 'boatyard' ||
        !isPositiveInt(raw.id) ||
        !isUsableTile(raw.tile)
      ) {
        continue;
      }
      const tile = copyTileCoord(raw.tile);
      const entry = isUsableTile(raw.entry) ? copyTileCoord(raw.entry) : copyTileCoord(tile);
      push(
        {
          id: raw.id,
          kind: 'boatyard',
          tile,
          orientation: 0,
          tiles: readDepotTileList(raw.tiles, tile),
        },
        entry,
      );
    }
  }
  const airportsState = state.airports;
  if (isRecord(airportsState) && Array.isArray(airportsState.airports)) {
    for (const raw of airportsState.airports) {
      if (
        !isRecord(raw) ||
        raw.kind !== 'hangar' ||
        !isPositiveInt(raw.id) ||
        !isUsableTile(raw.tile)
      ) {
        continue;
      }
      const tile = copyTileCoord(raw.tile);
      const entry = tile.y > 0 ? { x: tile.x, y: tile.y - 1 } : copyTileCoord(tile);
      push(
        {
          id: raw.id,
          kind: 'hangar',
          tile,
          orientation: 0,
          tiles: readDepotTileList(raw.tiles, tile),
        },
        entry,
      );
    }
  }
  return candidates;
}

function serviceLeadTypeId(vehicle: Pick<VehicleState, 'typeId' | 'units'>): string {
  if (isNonEmptyString(vehicle.typeId)) return vehicle.typeId;
  const first: unknown = Array.isArray(vehicle.units) ? vehicle.units[0] : undefined;
  return isRecord(first) && isNonEmptyString(first.typeId) ? first.typeId : '';
}

function serviceTrainHillPower(vehicle: Pick<VehicleState, 'typeId' | 'units'>): number {
  const first: unknown = Array.isArray(vehicle.units) ? vehicle.units[0] : undefined;
  const locoId = isRecord(first) && isNonEmptyString(first.typeId) ? first.typeId : vehicle.typeId;
  if (!isNonEmptyString(locoId)) return 1;
  const type = LIVE_VEHICLE_REGISTRY.byId.get(locoId);
  if (type && type.transport === 'train' && 'hill' in type && isFiniteNumber(type.hill)) {
    return type.hill;
  }
  return 1;
}

function loadServiceRailGraph(
  state: GameState,
  cache: { graph?: RailGraph | null },
): RailGraph | null {
  if (cache.graph !== undefined) return cache.graph;
  try {
    cache.graph = getRailGraph(state);
  } catch {
    cache.graph = null;
  }
  return cache.graph;
}

// Reachable route length in tiles, or null when the vehicle cannot reach the depot. The caller
// already handled a vehicle that sits at the depot (distance 0). Never throws.
function measureServiceDepot(
  state: GameState,
  vehicle: Pick<VehicleState, 'typeId' | 'units'>,
  transport: TransportKind,
  tile: TileCoord,
  candidate: ServiceDepotCandidate,
  railCache: { graph?: RailGraph | null },
): number | null {
  const mapSize = state.mapSize;
  const entry = candidate.entryTile;
  if (!isPositiveInt(mapSize) || !tileInBounds(entry, mapSize)) return null;
  if (transport === 'truck') {
    if (!tileInBounds(tile, mapSize)) return null;
    if (!Array.isArray(state.roads) || state.roads.length !== mapSize * mapSize) return null;
    try {
      if (!state.roads[tile.y * mapSize + tile.x] || !state.roads[entry.y * mapSize + entry.x]) {
        return null;
      }
      const path = findPath(state.roads as boolean[], mapSize, tile, entry);
      return path ? Math.max(0, path.length - 1) : null;
    } catch {
      return null;
    }
  }
  if (transport === 'train') {
    if (!tileInBounds(tile, mapSize)) return null;
    const graph = loadServiceRailGraph(state, railCache);
    if (!graph) return null;
    try {
      if (!graph.hasRail(tile.x, tile.y) || !graph.hasRail(entry.x, entry.y)) return null;
      const path = findTrainPath(graph, tile, entry, { hillPower: serviceTrainHillPower(vehicle) });
      return path ? Math.max(0, path.path.length - 1) : null;
    } catch {
      return null;
    }
  }
  if (transport === 'boat') {
    if (!tileInBounds(tile, mapSize)) return null;
    if (!Array.isArray(state.heights) || state.heights.length !== mapSize * mapSize) return null;
    try {
      const draft = shipDraft(serviceLeadTypeId(vehicle));
      const path = findWaterPath(state, tile, entry, { draft });
      return path ? Math.max(0, path.path.length - 1) : null;
    } catch {
      return null;
    }
  }
  // Plane: a direct flight leg that must stay inside the aircraft range.
  if (!tileInBounds(tile, mapSize)) return null;
  const range = planeRange(serviceLeadTypeId(vehicle));
  const distance = flightDistance(tile, entry);
  if (!Number.isFinite(distance)) return null;
  if (range > 0 && distance > range) return null;
  return distance;
}

// Find the nearest reachable depot of the kind that services the vehicle's transport: road
// depot for trucks, rail depot for trains, boatyard for boats, hangar for planes. Reachability
// follows the real transport network (road path, rail graph, water depth for the ship draft,
// aircraft range for planes). Returns a clear no-depot result (ok false, reason 'no_depot',
// error text) when no matching depot exists or none is reachable; it never throws for bad
// vehicle or state data.
export function findNearestServiceDepot(
  state: GameState,
  vehicle: Pick<VehicleState, 'id' | 'name' | 'transport' | 'typeId' | 'tile' | 'units'>,
  options: NearestServiceDepotOptions = {},
): ServiceDepotResult {
  const label = serviceVehicleLabel(vehicle);
  const transport = isRecord(vehicle) && isTransportKind(vehicle.transport) ? vehicle.transport : null;
  const vehicleId = isRecord(vehicle) && isPositiveInt(vehicle.id) ? vehicle.id : 0;
  if (transport === null) {
    return {
      ok: false,
      vehicleId,
      transport: null,
      reason: 'no_depot',
      detail: 'invalid',
      error: `No reachable depot for ${label}: unknown transport kind.`,
    };
  }
  const needed = DEPOT_KIND_FOR_TRANSPORT[transport];
  if (!isRecord(state)) {
    return {
      ok: false,
      vehicleId,
      transport,
      reason: 'no_depot',
      detail: 'invalid',
      error: `No reachable ${needed} for ${label}: game state is not available.`,
    };
  }
  if (!isUsableTile(vehicle.tile)) {
    return {
      ok: false,
      vehicleId,
      transport,
      reason: 'no_depot',
      detail: 'invalid',
      error: `No reachable ${needed} for ${label}: vehicle has no usable tile.`,
    };
  }
  const candidates = collectServiceDepots(state, options).filter(
    (candidate) => candidate.depot.kind === needed,
  );
  if (candidates.length === 0) {
    return {
      ok: false,
      vehicleId,
      transport,
      reason: 'no_depot',
      detail: 'missing',
      error: `No reachable ${needed} for ${label}: no ${needed} exists.`,
    };
  }
  const tile = copyTileCoord(vehicle.tile);
  const railCache: { graph?: RailGraph | null } = {};
  let best: { candidate: ServiceDepotCandidate; distance: number } | null = null;
  for (const candidate of candidates) {
    const { depot, entryTile: entry } = candidate;
    const atDepot =
      tileEquals(tile, depot.tile) ||
      tileEquals(tile, entry) ||
      depot.tiles.some((point) => tileEquals(point, tile));
    const distance = atDepot
      ? 0
      : measureServiceDepot(state, vehicle, transport, tile, candidate, railCache);
    if (distance === null) continue;
    if (
      best === null ||
      distance < best.distance ||
      (distance === best.distance && depot.id < best.candidate.depot.id)
    ) {
      best = { candidate, distance };
    }
  }
  if (best === null) {
    return {
      ok: false,
      vehicleId,
      transport,
      reason: 'no_depot',
      detail: 'unreachable',
      error: `No reachable ${needed} for ${label}.`,
    };
  }
  return {
    ok: true,
    vehicleId,
    transport,
    depot: best.candidate.depot,
    entryTile: best.candidate.entryTile,
    distance: best.distance,
  };
}
