import { getCargoType } from '../../data/cargoTypes';
import { SETTINGS } from '../../data/settings';
import { isOrderLoadRule } from '../routes/types';
import type { OrderLoadRule } from '../routes/types';

// FLT-004 full order rules. Plain TypeScript, no Three.js.
//
// Route orders carry their load rule in three saved fields: load, waitTicks and cargoId.
// This module is the single source for:
// 1. Rule metadata and editor text (labels, descriptions, options, summaries).
// 2. Reading, validating and updating the saved rule fields without changing the input.
// 3. The stop-service plan of each rule: whether the stop is skipped, whether accepted cargo is
//    unloaded, whether new cargo is loaded, whether the vehicle waits for a full load, how long
//    it dwells, and the alert to show when a full load cannot happen.
// 4. executeOrderService: a pure execution of the moves for one stop visit (unload, transfer,
//    load), returning the updated holds, the cargo left waiting at the stop and per-cargo move
//    lists. Nothing is paid and no hub store is updated here; the caller books payment or hub
//    storage from transferred/unloaded and loaded.
//
// Base rules (FLT-004 and FLT-035):
// - load:       unload accepted cargo, load what is available, dwell the normal stop time.
// - full:       unload accepted cargo, load available compatible cargo, and wait with zero dwell
//               ticks until the vehicle is full. When the stop cannot fill it, leave after the
//               normal dwell with an alert.
// - noLoad:     unload accepted cargo, load nothing, dwell the normal stop time.
// - skip:       skip the whole stop when the vehicle is empty or full of other cargo. Otherwise the
//               stop is served like load.
// - wait:       unload accepted cargo, load what is available, then stay for waitTicks.
// - noUnload:   unload nothing, load nothing and leave after the normal stop dwell.
// - skipAlways: pass the stop without service, with no dwell, unload or load.
// 'transfer' (FLT-021) is also accepted in saved data: unload matching cargo into a hub store
// without payment and do not load. Hub storage and payment rules belong to FLT-021.

// --- Rule metadata for the order editor ---

export const BASE_ORDER_RULES = ['load', 'full', 'noLoad', 'skip', 'wait', 'noUnload', 'skipAlways'] as const;
export type BaseOrderRule = (typeof BASE_ORDER_RULES)[number];

export const DEFAULT_ORDER_RULE: OrderLoadRule = 'load';
// Wait ticks a wait order gets when the rule changes to wait and no value is given.
export const DEFAULT_WAIT_TICKS = 40;

export interface OrderRuleInfo {
  readonly rule: OrderLoadRule;
  readonly label: string;
  readonly description: string;
  // True when the waitTicks field applies to this rule.
  readonly usesWaitTicks: boolean;
  // True when cargoId may filter the cargo for this rule.
  readonly allowsCargoFilter: boolean;
  readonly loadsCargo: boolean;
  readonly unloadsCargo: boolean;
  readonly waitsForFullLoad: boolean;
}

export const ORDER_RULE_INFO: Readonly<Record<OrderLoadRule, OrderRuleInfo>> = {
  load: {
    rule: 'load',
    label: 'Load if available',
    description: 'Unload accepted cargo, load what is waiting, then leave after the normal stop wait.',
    usesWaitTicks: false,
    allowsCargoFilter: true,
    loadsCargo: true,
    unloadsCargo: true,
    waitsForFullLoad: false,
  },
  full: {
    rule: 'full',
    label: 'Full load',
    description: 'Load compatible cargo and wait until the vehicle is full or no more compatible cargo can arrive.',
    usesWaitTicks: false,
    allowsCargoFilter: false,
    loadsCargo: true,
    unloadsCargo: true,
    waitsForFullLoad: true,
  },
  noLoad: {
    rule: 'noLoad',
    label: 'No load',
    description: 'Unload accepted cargo and leave without loading new cargo.',
    usesWaitTicks: false,
    allowsCargoFilter: false,
    loadsCargo: false,
    unloadsCargo: true,
    waitsForFullLoad: false,
  },
  skip: {
    rule: 'skip',
    label: 'Skip',
    description: 'Skip this stop when the vehicle is empty or full of other cargo; otherwise load if available.',
    usesWaitTicks: false,
    allowsCargoFilter: false,
    loadsCargo: true,
    unloadsCargo: true,
    waitsForFullLoad: false,
  },
  wait: {
    rule: 'wait',
    label: 'Wait',
    description: 'Unload accepted cargo, load what is waiting, then stay at the stop for the set number of ticks.',
    usesWaitTicks: true,
    allowsCargoFilter: false,
    loadsCargo: true,
    unloadsCargo: true,
    waitsForFullLoad: false,
  },
  transfer: {
    rule: 'transfer',
    label: 'Transfer',
    description: 'Unload matching cargo into a hub store without payment and do not load new cargo.',
    usesWaitTicks: false,
    allowsCargoFilter: true,
    loadsCargo: false,
    unloadsCargo: true,
    waitsForFullLoad: false,
  },
  noUnload: {
    rule: 'noUnload',
    label: 'No unload',
    description: 'Unload nothing and load nothing at this stop; leave after the normal stop wait.',
    usesWaitTicks: false,
    allowsCargoFilter: false,
    loadsCargo: false,
    unloadsCargo: false,
    waitsForFullLoad: false,
  },
  skipAlways: {
    rule: 'skipAlways',
    label: 'Skip always',
    description: 'Pass this stop without service: unload nothing, load nothing and do not dwell.',
    usesWaitTicks: false,
    allowsCargoFilter: false,
    loadsCargo: false,
    unloadsCargo: false,
    waitsForFullLoad: false,
  },
};

export interface OrderRuleOption {
  readonly rule: OrderLoadRule;
  readonly label: string;
  readonly description: string;
  readonly usesWaitTicks: boolean;
  readonly allowsCargoFilter: boolean;
}

export function isBaseOrderRule(value: unknown): value is BaseOrderRule {
  return typeof value === 'string' && (BASE_ORDER_RULES as readonly string[]).includes(value);
}

export function isKnownOrderRule(value: unknown): value is OrderLoadRule {
  return isOrderLoadRule(value);
}

// Rule info for a known rule. Throws for an unknown rule id.
export function getOrderRuleInfo(rule: unknown): OrderRuleInfo {
  if (!isOrderLoadRule(rule)) throw new Error(`Unknown order rule: ${String(rule)}.`);
  return ORDER_RULE_INFO[rule];
}

export function orderRuleLabel(rule: unknown): string {
  return getOrderRuleInfo(rule).label;
}

export function orderRuleDescription(rule: unknown): string {
  return getOrderRuleInfo(rule).description;
}

// Options for the rule picker in the order editor. The base rules are listed first, in order.
// Pass includeTransfer true to offer the legacy base rules plus the hub transfer rule (FLT-021).
// noUnload and skipAlways are in the default base list; a saved order with them always shows them.
const TRANSFER_PICKER_RULES: readonly OrderLoadRule[] = ['load', 'full', 'noLoad', 'skip', 'wait', 'transfer'];
export function getOrderRuleOptions(includeTransfer = false): OrderRuleOption[] {
  const rules: readonly OrderLoadRule[] = includeTransfer ? TRANSFER_PICKER_RULES : BASE_ORDER_RULES;
  return rules.map((rule) => {
    const info = ORDER_RULE_INFO[rule];
    return {
      rule,
      label: info.label,
      description: info.description,
      usesWaitTicks: info.usesWaitTicks,
      allowsCargoFilter: info.allowsCargoFilter,
    };
  });
}

// --- Saved rule fields and validation ---

export interface SavedOrderRule {
  readonly load: OrderLoadRule;
  readonly waitTicks: number;
  readonly cargoId: string | null;
}

export type OrderRuleParseResult =
  | { ok: true; rule: SavedOrderRule }
  | { ok: false; errors: string[] };

// Check the rule fields of an order. Missing fields take their saved defaults: load 'load',
// waitTicks 0, cargoId null. Extra order fields (id, stopId, tile, status, ghostTicks) are ignored.
export function orderRuleErrors(raw: unknown): string[] {
  if (!isRecord(raw)) return ['Order rule must be an object.'];
  const errors: string[] = [];
  const load = raw.load === undefined ? DEFAULT_ORDER_RULE : raw.load;
  if (!isOrderLoadRule(load)) {
    errors.push(`Unknown order rule: ${String(raw.load)}.`);
  }
  const waitTicks = raw.waitTicks === undefined ? 0 : raw.waitTicks;
  if (!isNonNegInt(waitTicks)) {
    errors.push('Order waitTicks must be a non-negative integer.');
  } else if (isOrderLoadRule(load)) {
    if (load === 'wait' && waitTicks < 1) {
      errors.push('Wait orders need waitTicks of at least 1.');
    } else if (load !== 'wait' && waitTicks !== 0) {
      errors.push('Order waitTicks must be 0 unless the rule is wait.');
    }
  }
  const cargoId = raw.cargoId === undefined ? null : raw.cargoId;
  if (cargoId !== null && (typeof cargoId !== 'string' || cargoId.trim().length === 0)) {
    errors.push('Order cargoId must be a non-empty string or null.');
  } else if (cargoId !== null && isOrderLoadRule(load) && !ORDER_RULE_INFO[load].allowsCargoFilter) {
    errors.push('Order cargoId is only allowed on load or transfer rules.');
  }
  return errors;
}

// Read the saved rule fields from an order or a raw save object. Applies the defaults for a
// missing load, waitTicks or cargoId so older orders keep loading as 'load'. Returns a fresh
// JSON-safe object, or every validation error.
export function readSavedOrderRule(raw: unknown): OrderRuleParseResult {
  const errors = orderRuleErrors(raw);
  if (errors.length > 0) return { ok: false, errors };
  const record = raw as Record<string, unknown>;
  const load: OrderLoadRule =
    record.load === undefined ? DEFAULT_ORDER_RULE : (record.load as OrderLoadRule);
  const waitTicks = record.waitTicks === undefined ? 0 : (record.waitTicks as number);
  let cargoId: string | null = null;
  if (typeof record.cargoId === 'string') cargoId = record.cargoId.trim();
  return { ok: true, rule: { load, waitTicks, cargoId } };
}

// Validated JSON-safe copy of the rule fields for saving. Throws when the rule is invalid.
export function serializeOrderRule(order: unknown): SavedOrderRule {
  const parsed = readSavedOrderRule(order);
  if (!parsed.ok) throw new Error(`Invalid order rule: ${parsed.errors.join(' ')}`);
  return { load: parsed.rule.load, waitTicks: parsed.rule.waitTicks, cargoId: parsed.rule.cargoId };
}

// --- Order editor updates ---

export const ORDER_RULE_PATCH_FIELDS = ['load', 'waitTicks', 'cargoId'] as const;

// Change the rule fields of an order in the editor. Returns a new valid saved rule and never
// changes current. Defaults that follow a rule change when the patch leaves them out:
// - Switching to wait sets waitTicks to DEFAULT_WAIT_TICKS; switching away from wait sets 0.
// - Cargo filters are kept only when both the old and the new rule allow a cargo filter.
// Explicit patch values always win and then pass the normal validation.
export function updateOrderRule(current: unknown, patch: unknown): OrderRuleParseResult {
  const base = current === undefined || current === null ? null : current;
  const currentParsed =
    base === null
      ? ({ ok: true, rule: { load: DEFAULT_ORDER_RULE, waitTicks: 0, cargoId: null } } as const)
      : readSavedOrderRule(base);
  if (!currentParsed.ok) return currentParsed;

  if (!isRecord(patch)) return { ok: false, errors: ['Order rule patch must be an object.'] };
  const keys = Object.keys(patch);
  const errors: string[] = [];
  if (keys.length === 0) errors.push('Order rule patch needs at least one field.');
  for (const key of keys) {
    if (!(ORDER_RULE_PATCH_FIELDS as readonly string[]).includes(key)) {
      errors.push(`Order rule patch has unknown field ${key}.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const from = currentParsed.rule;
  const newLoadRaw = patch.load === undefined ? from.load : patch.load;
  const candidate: Record<string, unknown> = {
    load: newLoadRaw,
    waitTicks: patch.waitTicks !== undefined ? patch.waitTicks : from.waitTicks,
    cargoId: patch.cargoId !== undefined ? patch.cargoId : from.cargoId,
  };
  if (patch.load !== undefined && patch.load !== from.load) {
    if (patch.waitTicks === undefined) {
      candidate.waitTicks = patch.load === 'wait' ? DEFAULT_WAIT_TICKS : 0;
    }
    if (patch.cargoId === undefined) {
      const newAllowsFilter = isOrderLoadRule(newLoadRaw) && ORDER_RULE_INFO[newLoadRaw].allowsCargoFilter;
      const oldAllowsFilter = ORDER_RULE_INFO[from.load].allowsCargoFilter;
      candidate.cargoId = newAllowsFilter && oldAllowsFilter ? from.cargoId : null;
    }
  }
  return readSavedOrderRule(candidate);
}

// Pick another load rule for an order, with the same defaults as updateOrderRule.
export function setOrderRule(current: unknown, load: unknown): OrderRuleParseResult {
  return updateOrderRule(current, { load });
}

// One-line text for the order editor and order rows, for example 'Load if available (grain)',
// 'Full load', 'Skip' or 'Wait 40 ticks'. Throws when the rule fields are invalid.
export function orderRuleSummary(raw: unknown): string {
  const parsed = readSavedOrderRule(raw);
  if (!parsed.ok) throw new Error(`Invalid order rule: ${parsed.errors.join(' ')}`);
  const rule = parsed.rule;
  const info = ORDER_RULE_INFO[rule.load];
  let text: string = info.label;
  if (info.usesWaitTicks) text += ` ${rule.waitTicks} ticks`;
  if (rule.cargoId !== null) text += ` (${rule.cargoId})`;
  return text;
}

// --- Stop service plans ---

// One cargo space: a truck, plane or boat hold, or one train wagon. A hold carries one cargo
// type at a time. free is the number of units it can still take. accepts lists the cargo IDs
// the hold may load; null or missing means any cargo, [] means none.
export interface OrderHold {
  readonly cargoId: string | null;
  readonly amount: number;
  readonly free: number;
  readonly accepts?: readonly string[] | null;
}

export interface OrderVehicleState {
  readonly holds: readonly OrderHold[];
}

export interface StopUnloadEntry {
  readonly cargoId: string;
  // Units the stop can take now. Missing or null means no limit. Entries with the same cargoId
  // add their room; one unlimited entry makes that cargo unlimited.
  readonly room?: number | null;
}

export interface StopGoods {
  // Cargo the stop accepts from a vehicle.
  readonly unload?: readonly StopUnloadEntry[];
  // Cargo units waiting at the stop to be loaded, by cargo ID.
  readonly available?: Readonly<Record<string, number>>;
  // Cargo units that can still arrive while the vehicle dwells here, by cargo ID. For example a
  // producer keeps making cargo during a full load wait.
  readonly refill?: Readonly<Record<string, number>>;
}

export interface StopServiceOptions {
  // Normal dwell after service for this stop or transport kind. Default: SETTINGS.stationDwellTicks.
  readonly dwellTicks?: number;
}

export interface OrderServicePlan {
  readonly rule: OrderLoadRule;
  readonly cargoFilter: string | null;
  // 'skip' means pass the stop without stopping: no unload, no load, no dwell and no alert.
  readonly action: 'service' | 'skip';
  // True when accepted cargo is unloaded (sold at the stop, or moved to the hub store for transfer).
  readonly unload: boolean;
  // True for transfer orders: unload without payment into the hub store.
  readonly transfer: boolean;
  // True when cargo the vehicle can carry may be loaded from the stop.
  readonly loadCargo: boolean;
  // True for full load orders while the stop can still fill the vehicle. Stay dwelling with
  // zero dwell ticks and check the plan again as cargo moves. False means the normal dwell.
  readonly waitForFullLoad: boolean;
  // Ticks to stay after service. 0 while waitForFullLoad is true or the stop is skipped.
  readonly dwellTicks: number;
  // Alert to show, for example when a full load cannot happen at this stop.
  readonly alert: string | null;
}

export type StopServicePlanResult =
  | { ok: true; plan: OrderServicePlan }
  | { ok: false; errors: string[] };

// Build the stop-service plan for one order at one stop. Pure: it reads the order rule fields,
// the vehicle holds and the stop goods, and changes nothing. The caller applies the cargo moves
// (unload accepted cargo, load available compatible cargo) and uses waitForFullLoad, dwellTicks
// and alert to run the dwell.
export function planStopService(
  order: unknown,
  vehicle?: unknown,
  stop?: unknown,
  options?: unknown,
): StopServicePlanResult {
  const errors = orderRuleErrors(order);
  let defaultDwell: number = SETTINGS.stationDwellTicks;
  if (options !== undefined) {
    if (!isRecord(options)) {
      errors.push('Stop service options must be an object.');
    } else if (options.dwellTicks !== undefined) {
      if (!isNonNegInt(options.dwellTicks)) {
        errors.push('Dwell ticks must be a non-negative integer.');
      } else {
        defaultDwell = options.dwellTicks;
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const parsed = readSavedOrderRule(order);
  if (!parsed.ok) return parsed;
  const rule = parsed.rule;
  const holds = safeHolds(vehicle);
  const goods = safeGoods(stop);

  switch (rule.load) {
    case 'load':
    case 'full':
    case 'noLoad':
    case 'noUnload':
    case 'wait':
    case 'transfer':
      return { ok: true, plan: buildServicePlan(rule, holds, goods, defaultDwell) };
    case 'skipAlways':
      return {
        ok: true,
        plan: {
          rule: 'skipAlways',
          cargoFilter: rule.cargoId,
          action: 'skip',
          unload: false,
          transfer: false,
          loadCargo: false,
          waitForFullLoad: false,
          dwellTicks: 0,
          alert: null,
        },
      };
    case 'skip':
      if (shouldSkipStop(holds, goods)) {
        return {
          ok: true,
          plan: {
            rule: 'skip',
            cargoFilter: rule.cargoId,
            action: 'skip',
            unload: false,
            transfer: false,
            loadCargo: false,
            waitForFullLoad: false,
            dwellTicks: 0,
            alert: null,
          },
        };
      }
      return { ok: true, plan: buildServicePlan(rule, holds, goods, defaultDwell) };
    default:
      return { ok: false, errors: [`Unknown order rule: ${String(rule.load)}.`] };
  }
}

// Build the service plan from ORDER_RULE_INFO so the editor flags and runtime behavior cannot
// drift apart. Full load orders run the full-load check; wait orders use waitTicks.
function buildServicePlan(
  rule: SavedOrderRule,
  holds: readonly SafeHold[],
  goods: SafeGoods,
  defaultDwell: number,
): OrderServicePlan {
  const info = ORDER_RULE_INFO[rule.load];
  let waitForFullLoad = false;
  let alert: string | null = null;
  let dwellTicks = defaultDwell;
  if (info.waitsForFullLoad) {
    const analysis = analyzeFullLoad(holds, goods);
    waitForFullLoad = analysis.waitForFullLoad;
    alert = analysis.alert;
    if (waitForFullLoad) dwellTicks = 0;
  }
  if (info.usesWaitTicks) dwellTicks = rule.waitTicks;
  return {
    rule: rule.load,
    cargoFilter: rule.cargoId,
    action: 'service',
    unload: info.unloadsCargo,
    transfer: rule.load === 'transfer',
    loadCargo: info.loadsCargo,
    waitForFullLoad,
    dwellTicks,
    alert,
  };
}

// --- Stop service execution ---

export interface CargoMove {
  readonly cargoId: string;
  readonly amount: number;
}

export interface StopServiceExecution {
  // The plan decided before the moves. For a full load order, call planStopService again with
  // the updated holds and the stop's remaining available cargo plus refill to decide whether
  // the vehicle keeps waiting.
  readonly plan: OrderServicePlan;
  // Holds after unloading and loading. Fresh objects; the input vehicle is never changed.
  readonly holds: OrderHold[];
  // Units left waiting at the stop after loading, by cargo ID. Zero amounts are left out.
  readonly available: Record<string, number>;
  // Units unloaded from the vehicle, by cargo ID.
  readonly unloaded: CargoMove[];
  // Units unloaded for a hub transfer without payment (a subset of unloaded).
  readonly transferred: CargoMove[];
  // Units loaded into the vehicle, by cargo ID.
  readonly loaded: CargoMove[];
}

export type StopServiceExecutionResult =
  | { ok: true; execution: StopServiceExecution }
  | { ok: false; errors: string[] };

// Execute one stop visit for an order: unload accepted cargo, move a matching cargo filter for
// transfer, then load available compatible cargo. A skipped stop moves nothing. Holds load one
// cargo type at a time; an empty hold takes the compatible cargo type with the most units left
// at the stop (ties keep the stop's cargo order). Pure: the order, vehicle and stop inputs are
// never changed. Payment for sold cargo and hub storage for transferred cargo happen in the
// caller using the unloaded, transferred and loaded lists.
export function executeOrderService(
  order: unknown,
  vehicle?: unknown,
  stop?: unknown,
  options?: unknown,
): StopServiceExecutionResult {
  const planned = planStopService(order, vehicle, stop, options);
  if (!planned.ok) return planned;
  const plan = planned.plan;

  interface WorkHold {
    cargoId: string | null;
    amount: number;
    free: number;
    accepts: readonly string[] | null;
  }
  const work: WorkHold[] = safeHolds(vehicle).map((hold) => ({
    cargoId: hold.cargoId,
    amount: hold.amount,
    free: hold.free,
    accepts: hold.accepts,
  }));
  const goods = safeGoods(stop);
  const unloadRoom = goods.unload.map((entry) => ({ cargoId: entry.cargoId, room: entry.room }));
  const available = new Map(goods.available);
  const unloadedMoves = new Map<string, number>();
  const transferredMoves = new Map<string, number>();
  const loadedMoves = new Map<string, number>();

  if (plan.action === 'service') {
    if (plan.unload) {
      for (const hold of work) {
        if (hold.cargoId === null || hold.amount <= 0) continue;
        const cargoId = hold.cargoId;
        // A transfer order with a cargo filter only moves that cargo into the hub store.
        if (plan.transfer && plan.cargoFilter !== null && cargoId !== plan.cargoFilter) continue;
        const entry = unloadRoom.find((item) => item.cargoId === cargoId && item.room !== 0);
        if (!entry) continue;
        const amount = entry.room === null ? hold.amount : Math.min(hold.amount, entry.room);
        if (amount <= 0) continue;
        if (entry.room !== null) entry.room -= amount;
        hold.amount -= amount;
        hold.free += amount;
        if (hold.amount <= 0) {
          hold.amount = 0;
          hold.cargoId = null;
        }
        addMove(unloadedMoves, cargoId, amount);
        if (plan.transfer) addMove(transferredMoves, cargoId, amount);
      }
    }
    if (plan.loadCargo) {
      for (const hold of work) {
        if (hold.free <= 0) continue;
        let chosen: string | null = null;
        let chosenAmount = 0;
        for (const [cargoId, units] of available) {
          if (units <= 0) continue;
          if (plan.cargoFilter !== null && cargoId !== plan.cargoFilter) continue;
          if (hold.accepts !== null && !hold.accepts.includes(cargoId)) continue;
          // A hold that still carries cargo takes only that cargo type.
          if (hold.cargoId !== null && hold.amount > 0 && hold.cargoId !== cargoId) continue;
          if (units > chosenAmount) {
            chosen = cargoId;
            chosenAmount = units;
          }
        }
        if (chosen === null) continue;
        const amount = Math.min(hold.free, chosenAmount);
        if (amount <= 0) continue;
        available.set(chosen, chosenAmount - amount);
        if (hold.cargoId === null || hold.amount <= 0) hold.cargoId = chosen;
        hold.amount += amount;
        hold.free -= amount;
        addMove(loadedMoves, chosen, amount);
      }
    }
  }

  const availableOut: Record<string, number> = {};
  for (const [cargoId, units] of available) {
    if (units > 0) availableOut[cargoId] = units;
  }
  return {
    ok: true,
    execution: {
      plan,
      holds: work.map((hold) => ({
        cargoId: hold.cargoId,
        amount: hold.amount,
        free: hold.free,
        accepts: hold.accepts === null ? null : [...hold.accepts],
      })),
      available: availableOut,
      unloaded: movesToArray(unloadedMoves),
      transferred: movesToArray(transferredMoves),
      loaded: movesToArray(loadedMoves),
    },
  };
}

function addMove(moves: Map<string, number>, cargoId: string, amount: number): void {
  if (amount <= 0) return;
  moves.set(cargoId, (moves.get(cargoId) ?? 0) + amount);
}

function movesToArray(moves: ReadonlyMap<string, number>): CargoMove[] {
  const out: CargoMove[] = [];
  for (const [cargoId, amount] of moves) {
    if (amount > 0) out.push({ cargoId, amount });
  }
  return out;
}

// --- Internal helpers ---

interface SafeHold {
  readonly cargoId: string | null;
  readonly amount: number;
  readonly free: number;
  readonly accepts: readonly string[] | null;
}

interface SafeUnloadEntry {
  readonly cargoId: string;
  // null means unlimited room.
  readonly room: number | null;
}

interface SafeGoods {
  readonly unload: readonly SafeUnloadEntry[];
  readonly available: ReadonlyMap<string, number>;
  readonly refill: ReadonlyMap<string, number>;
}

function safeHolds(vehicle: unknown): SafeHold[] {
  if (!isRecord(vehicle) || !Array.isArray(vehicle.holds)) return [];
  const holds: SafeHold[] = [];
  for (const raw of vehicle.holds) {
    if (!isRecord(raw)) continue;
    const amount = toNonNegAmount(raw.amount);
    const free = toNonNegAmount(raw.free);
    let cargoId: string | null = null;
    if (amount > 0 && typeof raw.cargoId === 'string' && raw.cargoId.length > 0) {
      cargoId = raw.cargoId;
    }
    let accepts: readonly string[] | null = null;
    if (Array.isArray(raw.accepts)) {
      accepts = raw.accepts.filter((id): id is string => typeof id === 'string' && id.length > 0);
    }
    holds.push({ cargoId, amount: cargoId === null ? 0 : amount, free, accepts });
  }
  return holds;
}

function safeGoods(stop: unknown): SafeGoods {
  const unload: SafeUnloadEntry[] = [];
  const available = new Map<string, number>();
  const refill = new Map<string, number>();
  if (!isRecord(stop)) return { unload, available, refill };

  if (Array.isArray(stop.unload)) {
    // Entries for the same cargo add their room; one unlimited entry makes it unlimited.
    const rooms = new Map<string, number | null>();
    for (const raw of stop.unload) {
      if (!isRecord(raw) || typeof raw.cargoId !== 'string' || raw.cargoId.length === 0) continue;
      let room: number | null = null;
      if (raw.room !== undefined && raw.room !== null) {
        if (typeof raw.room !== 'number' || !Number.isFinite(raw.room)) continue;
        room = Math.floor(raw.room);
        if (room <= 0) continue;
      }
      const existing = rooms.get(raw.cargoId);
      if (existing === undefined) rooms.set(raw.cargoId, room);
      else if (existing === null || room === null) rooms.set(raw.cargoId, null);
      else rooms.set(raw.cargoId, existing + room);
    }
    for (const [cargoId, room] of rooms) unload.push({ cargoId, room });
  }
  readCargoMap(stop.available, available);
  readCargoMap(stop.refill, refill);
  return { unload, available, refill };
}

function readCargoMap(raw: unknown, target: Map<string, number>): void {
  if (!isRecord(raw)) return;
  for (const [cargoId, value] of Object.entries(raw)) {
    if (cargoId.length === 0) continue;
    const amount = toNonNegAmount(value);
    if (amount > 0) target.set(cargoId, amount);
  }
}

function amountUnloaded(hold: SafeHold, goods: SafeGoods): number {
  if (hold.cargoId === null || hold.amount <= 0) return 0;
  const entry = goods.unload.find((item) => item.cargoId === hold.cargoId);
  if (!entry) return 0;
  return entry.room === null ? hold.amount : Math.min(hold.amount, entry.room);
}

// Skip rule: skip when the vehicle is empty, or when it is full and none of its cargo is useful
// at this stop (cargo the stop unloads or cargo the stop can load). A vehicle that is not full
// always visits the stop. skipAlways is handled before this check and always skips.
function shouldSkipStop(holds: readonly SafeHold[], goods: SafeGoods): boolean {
  let total = 0;
  let free = 0;
  for (const hold of holds) {
    total += hold.amount;
    free += hold.free;
  }
  if (total <= 0) return true;
  if (holds.length === 0 || free > 0) return false;
  const useful = new Set<string>();
  for (const entry of goods.unload) useful.add(entry.cargoId);
  for (const cargoId of goods.available.keys()) useful.add(cargoId);
  for (const cargoId of goods.refill.keys()) useful.add(cargoId);
  for (const hold of holds) {
    if (hold.cargoId !== null && hold.amount > 0 && useful.has(hold.cargoId)) return false;
  }
  return true;
}

interface FullLoadAnalysis {
  readonly waitForFullLoad: boolean;
  readonly alert: string | null;
}

// Full load: look at the holds after accepted cargo is unloaded. Each hold that can load some
// offered cargo must be fillable from cargo waiting plus cargo that can still arrive. A hold
// fills from one cargo type at a time. Holds that cannot load any offered cargo (for example a
// tank wagon at a grain stop) do not count toward the full load wait.
function analyzeFullLoad(holds: readonly SafeHold[], goods: SafeGoods): FullLoadAnalysis {
  if (holds.length === 0) {
    return { waitForFullLoad: false, alert: 'No compatible cargo here to fill the vehicle.' };
  }
  interface WorkHold {
    readonly cargoId: string | null;
    readonly amount: number;
    readonly free: number;
    readonly accepts: readonly string[] | null;
  }
  const work: WorkHold[] = [];
  for (const hold of holds) {
    const unloaded = amountUnloaded(hold, goods);
    const remaining = hold.amount - unloaded;
    let cargoId: string | null = null;
    if (remaining > 0 && hold.cargoId !== null) cargoId = hold.cargoId;
    work.push({ cargoId, amount: remaining, free: hold.free + unloaded, accepts: hold.accepts });
  }
  const totalFree = work.reduce((sum, hold) => sum + hold.free, 0);
  if (totalFree <= 0) {
    const totalCargo = work.reduce((sum, hold) => sum + hold.amount, 0);
    // A loaded hold with no free space is already full; a hold with no space and no cargo
    // cannot take a full load at all.
    if (totalCargo > 0) return { waitForFullLoad: false, alert: null };
    return { waitForFullLoad: false, alert: 'No compatible cargo here to fill the vehicle.' };
  }

  // Units of each offered cargo type that can be loaded now or while the vehicle waits.
  const offered: string[] = [];
  const supply = new Map<string, number>();
  for (const cargoId of [...goods.available.keys(), ...goods.refill.keys()]) {
    if (offered.includes(cargoId)) continue;
    const units = (goods.available.get(cargoId) ?? 0) + (goods.refill.get(cargoId) ?? 0);
    if (units <= 0) continue;
    offered.push(cargoId);
    supply.set(cargoId, units);
  }

  // A hold that can load offered cargo counts toward the full load. Each hold loads one cargo
  // type at a time, so it needs one cargo type with enough shared supply for its free space.
  const plans: Array<{ readonly free: number; readonly acceptable: string[]; readonly order: number }> = [];
  work.forEach((hold, order) => {
    if (hold.free <= 0) return;
    const acceptable: string[] = [];
    for (const cargoId of offered) {
      if (hold.accepts !== null && !hold.accepts.includes(cargoId)) continue;
      if (hold.cargoId !== null && hold.cargoId !== cargoId) continue;
      acceptable.push(cargoId);
    }
    if (acceptable.length > 0) plans.push({ free: hold.free, acceptable, order });
  });
  if (plans.length === 0) {
    return { waitForFullLoad: false, alert: 'No compatible cargo here to fill the vehicle.' };
  }
  if (canFillAllHolds(plans, supply)) return { waitForFullLoad: true, alert: null };

  // Name a cargo the failed check ran short of: first a hold no single cargo can fill, else the
  // cargo with the most supply for the first hold in plan order.
  const byOrder = plans.slice().sort((a, b) => a.order - b.order);
  let unfillableCargo: string | null = null;
  for (const entry of byOrder) {
    let best = 0;
    for (const cargoId of entry.acceptable) best = Math.max(best, supply.get(cargoId) ?? 0);
    if (best < entry.free) {
      let bestUnits = -1;
      for (const cargoId of entry.acceptable) {
        const units = supply.get(cargoId) ?? 0;
        if (units > bestUnits) {
          bestUnits = units;
          unfillableCargo = cargoId;
        }
      }
      break;
    }
  }
  if (unfillableCargo === null) {
    let bestUnits = -1;
    for (const cargoId of byOrder[0].acceptable) {
      const units = supply.get(cargoId) ?? 0;
      if (units > bestUnits) {
        bestUnits = units;
        unfillableCargo = cargoId;
      }
    }
  }
  const name = unfillableCargo !== null ? cargoDisplayName(unfillableCargo) : 'cargo';
  return { waitForFullLoad: false, alert: `Not enough ${name} here to fill the vehicle.` };
}

interface HoldFillPlan {
  readonly free: number;
  readonly acceptable: readonly string[];
}

// Exact check: can every hold get one acceptable cargo type whose shared supply covers its free
// space? Backtracking with memo on (hold index, remaining supply). Holds are tried most
// constrained first only for speed; the answer does not depend on hold order.
function canFillAllHolds(plans: readonly HoldFillPlan[], supply: ReadonlyMap<string, number>): boolean {
  const ordered = plans.slice().sort((a, b) => a.acceptable.length - b.acceptable.length);
  const cargoIds = [...supply.keys()];
  const units = cargoIds.map((cargoId) => supply.get(cargoId) ?? 0);
  const indexByCargo = new Map<string, number>();
  cargoIds.forEach((cargoId, index) => indexByCargo.set(cargoId, index));
  const failed = new Set<string>();

  const search = (planIndex: number): boolean => {
    if (planIndex === ordered.length) return true;
    const key = `${planIndex}|${units.join(',')}`;
    if (failed.has(key)) return false;
    const plan = ordered[planIndex];
    for (const cargoId of plan.acceptable) {
      const index = indexByCargo.get(cargoId);
      if (index === undefined) continue;
      if (units[index] < plan.free) continue;
      units[index] -= plan.free;
      if (search(planIndex + 1)) return true;
      units[index] += plan.free;
    }
    failed.add(key);
    return false;
  };

  return search(0);
}

function cargoDisplayName(cargoId: string): string {
  try {
    const type = getCargoType(cargoId);
    if (typeof type.name === 'string' && type.name.length > 0) return type.name;
  } catch {
    // Unknown cargo ids fall back to the raw id.
  }
  return cargoId;
}

function toNonNegAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}
