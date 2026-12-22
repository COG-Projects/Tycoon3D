import { getOrientation, isOrientation } from '../../../data/orientation';
import { isTrainLocoType, isTrainWagonType, type VehicleEra, type VehicleType } from '../../../data/vehicles/types';
import type { GameState, TileCoord } from '../../types';
import type { VehicleRegistry } from '../../unlocks/registry';
import { FLEET_VEHICLE_REGISTRY } from '../actions';
import { DEPOT_KIND_FOR_TRANSPORT } from '../draftTypes';
import { getVehicleReliability } from '../service';
import { isDepotKind, isTransportKind, type Depot, type TransportKind, type VehicleState } from '../types';
import { AUTO_REPLACE_RULES, clamp01, isAutoReplaceScope, isFiniteNumber, isNonEmptyString, isPositiveInt, isRecord, isRegistryLike, isUsableTile, isWholeNumber, resolveOptions, round6, tileEquals, type AutoReplaceBook, type AutoReplaceHolder, type AutoReplaceOptions, type AutoReplaceRule, type AutoReplaceRuleInput, type AutoReplaceRuleResult, type AutoReplaceTarget, type AutoReplaceTrigger, type MaintainCountRule, type MaintainCountRuleInput, type MaintainCountRuleResult, type ParsedTarget, type ResolvedDepot, type ResolvedOptions, type TriggerEvaluation } from './types';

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

export function targetShapeError(raw: unknown): string | null {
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

export function parseWagonTypes(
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

export function parseTarget(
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

export function checkEraTarget(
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

export function isUsableFleetDepot(value: unknown): value is Depot {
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

export function entryTile(tile: TileCoord, orientation: unknown): TileCoord {
  if (!isOrientation(orientation)) return { x: tile.x, y: tile.y };
  const info = getOrientation(orientation);
  return { x: tile.x + info.dx, y: tile.y + info.dy };
}

export function collectDepotTiles(found: Depot, tile: TileCoord): TileCoord[] {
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

export function resolveDepot(state: GameState, depotId: number, opts: ResolvedOptions): ResolvedDepot | null {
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

export function checkDepotFor(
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

export function isAtDepot(tile: TileCoord, depot: ResolvedDepot): boolean {
  if (tileEquals(tile, depot.tile) || tileEquals(tile, depot.entry)) return true;
  return depot.tiles.some((candidate) => tileEquals(candidate, tile));
}

// Vehicles parked at the depot, excluding one vehicle whose bay frees up (the old vehicle in a
// whole replacement).
export function countVehiclesAtDepot(state: GameState, depot: ResolvedDepot, excludeId: number | null): number {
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

export function readBook(state: GameState): { ok: true; book: AutoReplaceBook | null } | { ok: false; error: string } {
  if (!isRecord(state)) return { ok: false, error: 'Game state is not valid.' };
  const raw: unknown = (state as AutoReplaceHolder).autoReplace;
  if (raw === undefined) return { ok: true, book: null };
  if (!isRecord(raw) || !Array.isArray(raw.rules) || !Array.isArray(raw.maintain)) {
    return { ok: false, error: 'Auto-replace book is not valid.' };
  }
  return { ok: true, book: raw as unknown as AutoReplaceBook };
}

export function ensureBook(state: GameState, existing: AutoReplaceBook | null): AutoReplaceBook {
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

export interface ValidatedRuleFields {
  vehicleId: number | null;
  transport: TransportKind;
  trigger: AutoReplaceTrigger;
  target: AutoReplaceTarget;
  depotId: number;
}

export function validateRuleInput(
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

export function validateMaintainInput(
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

