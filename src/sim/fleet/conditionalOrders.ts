// FLT-011 conditional orders. Plain TypeScript, no Three.js and no DOM/UI coupling.
//
// A ConditionalOrderProgram attaches deterministic branches to route orders.
// - Conditions can test cargo, cash, load level (percent of capacity) or stop state.
// - Every branch has one or more conditions; all conditions must pass (AND).
// - Rules are evaluated by orderIndex. When a branch matches, its target is followed.
//   When no branch matches, the rule's otherwise target is used when set; otherwise the
//   next route order is used. A target is an order index, 'next' or 'end'.
// - FLT-034: conditions can also test vehicle health at order advance: age (ticks), unit
//   condition (0..1), reliability (0..1) and needs service (boolean). The context fields
//   ageTicks, condition, reliability and needsService are optional so older callers and
//   saved programs keep working; a missing value uses the default (age 0, condition 1,
//   reliability 1, needs service false). vehicleConditionValues derives the four values
//   from a vehicle and a caller-supplied reliability, and withVehicleConditions merges
//   them into a conditional order context.
// - Saved programs are plain JSON-safe data validated by readSavedConditionalProgram and
//   serializeConditionalProgram. conditionalOrderEditorRows gives editor display rows.
//   A route's attached program (plans.ts getRouteConditionalOrders) is plain JSON data on
//   the route and round-trips through the game save as part of the route object.
// - resolveConditionalOrder makes one deterministic branch decision.
// - simulateConditionalOrders follows a whole chain and guards against loops: a repeated
//   (orderIndex, context) state stops with status 'loop', and maxHopGuard stops long chains
//   with status 'loop-guard'.

export const CONDITIONAL_PROGRAM_VERSION = 1 as const;
export const DEFAULT_MAX_HOP_GUARD = 64;
export const MAX_HOP_GUARD_LIMIT = 10_000;

export const STOP_STATES = ['open', 'closed', 'hasCargo', 'empty', 'full', 'blocked'] as const;
export type StopState = (typeof STOP_STATES)[number];

export const CONDITION_FIELDS = [
  'cargo',
  'cash',
  'loadLevel',
  'stopState',
  'age',
  'condition',
  'reliability',
  'needsService',
] as const;

// Weakest unit condition below this value means the vehicle needs service (matches the
// default low_condition alert threshold). A breakdown alert also counts as needing service.
export const NEEDS_SERVICE_CONDITION_THRESHOLD = 0.3;
export type ConditionField = (typeof CONDITION_FIELDS)[number];

export const NUMERIC_CONDITION_OPS = ['atLeast', 'atMost', 'lessThan', 'moreThan', 'equals'] as const;
export type NumericConditionOp = (typeof NUMERIC_CONDITION_OPS)[number];

export const CARGO_CONDITION_OPS = ['has', 'notHas', 'atLeast', 'atMost'] as const;
export type CargoConditionOp = (typeof CARGO_CONDITION_OPS)[number];

export interface CargoCondition {
  field: 'cargo';
  cargoId: string;
  op: CargoConditionOp;
  // Required for atLeast and atMost; absent for has and notHas.
  value?: number;
}

export interface CashCondition {
  field: 'cash';
  op: NumericConditionOp;
  value: number;
}

export interface LoadLevelCondition {
  field: 'loadLevel';
  op: NumericConditionOp;
  // Percent of vehicle capacity, 0..100.
  value: number;
}

export interface StopStateCondition {
  field: 'stopState';
  state: StopState;
  // When true the condition passes when the stop state is anything except `state`.
  negate?: boolean;
}

export interface AgeCondition {
  field: 'age';
  op: NumericConditionOp;
  // Vehicle age in ticks (oldest unit age).
  value: number;
}

export interface UnitCondition {
  field: 'condition';
  op: NumericConditionOp;
  // Weakest unit condition, 0..1 (1 is like new).
  value: number;
}

export interface ReliabilityCondition {
  field: 'reliability';
  op: NumericConditionOp;
  // Effective vehicle reliability, 0..1.
  value: number;
}

export interface NeedsServiceCondition {
  field: 'needsService';
  // True tests that the vehicle needs service, false tests that it does not.
  value: boolean;
}

export type OrderCondition =
  | CargoCondition
  | CashCondition
  | LoadLevelCondition
  | StopStateCondition
  | AgeCondition
  | UnitCondition
  | ReliabilityCondition
  | NeedsServiceCondition;

// Target of a branch: a 0-based route order index, the next order, or the end of the route.
export type ConditionalTarget = number | 'next' | 'end';

export interface ConditionalBranch {
  // All conditions must pass for the branch to be taken. Must not be empty.
  when: OrderCondition[];
  target: ConditionalTarget;
}

export interface ConditionalOrderRule {
  id: string;
  // 0-based route order index this rule is attached to.
  orderIndex: number;
  // Branch checks run in list order; the first matching branch wins.
  branches: ConditionalBranch[];
  // Used when no branch matches. null means continue to the next route order.
  otherwise: ConditionalTarget | null;
}

export interface ConditionalOrderProgram {
  version: typeof CONDITIONAL_PROGRAM_VERSION;
  orderCount: number;
  rules: ConditionalOrderRule[];
  maxHopGuard: number;
}

export type SavedConditionalProgram = ConditionalOrderProgram;

export interface ConditionalOrderContext {
  // Cargo units held in the vehicle, keyed by cargo id.
  cargo: Readonly<Record<string, number>>;
  // Total cargo units the vehicle can hold.
  capacity: number;
  // Current company cash.
  cash: number;
  // Current state of the stop being considered.
  stopState: StopState;
  // Optional vehicle health values (FLT-034). Missing values use defaults: 0, 1, 1, false.
  ageTicks?: number;
  condition?: number;
  reliability?: number;
  needsService?: boolean;
}

export interface ConditionalParseOk {
  ok: true;
  program: ConditionalOrderProgram;
}

export interface ConditionalParseError {
  ok: false;
  errors: string[];
}

export type ConditionalParseResult = ConditionalParseOk | ConditionalParseError;

export interface ConditionalOrderResolution {
  orderIndex: number;
  // Rule that decided the target, or null when no rule is attached or no branch/otherwise matched.
  matchedRuleId: string | null;
  // Index of the branch that matched, or null when otherwise/fallthrough decided the target.
  matchedBranchIndex: number | null;
  tookBranch: boolean;
  usedOtherwise: boolean;
  // Resolved next route order index, or null at the end of the route.
  target: number | null;
  targetKind: 'order' | 'end';
  // True when the target is the current order index (caught by the loop guard).
  selfLoop: boolean;
  // Per-branch results for the rule, in branch order.
  branchResults: boolean[];
}

export interface ConditionalSimulationStep {
  orderIndex: number;
  resolution: ConditionalOrderResolution;
}

export interface ConditionalSimulationResult {
  status: 'end' | 'loop' | 'loop-guard';
  steps: ConditionalSimulationStep[];
  // Route order indexes visited in this simulation, in visit order.
  visited: number[];
  // Order index where a repeated state was found; null when no loop.
  loopOrderIndex: number | null;
  hops: number;
}

export interface ConditionalEditorRow {
  ruleId: string;
  orderIndex: number;
  kind: 'branch' | 'otherwise';
  branchIndex: number | null;
  conditionText: string;
  targetText: string;
  label: string;
  summary: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function includes<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).includes(value);
}

export function isStopState(value: unknown): value is StopState {
  return includes(STOP_STATES, value);
}

export function isConditionField(value: unknown): value is ConditionField {
  return includes(CONDITION_FIELDS, value);
}

export function isNumericConditionOp(value: unknown): value is NumericConditionOp {
  return includes(NUMERIC_CONDITION_OPS, value);
}

export function isCargoConditionOp(value: unknown): value is CargoConditionOp {
  return includes(CARGO_CONDITION_OPS, value);
}

// --- Validation and saving ---

function normalizeTarget(
  raw: unknown,
  orderCount: number,
  label: string,
  errors: string[],
): ConditionalTarget {
  if (raw === 'next' || raw === 'end') return raw;
  if (isNonNegativeInt(raw) && raw < orderCount) return raw;
  errors.push(
    `${label} must be 'next', 'end' or an order index from 0 to ${Math.max(0, orderCount - 1)}.`,
  );
  return 'end';
}

function normalizeCondition(
  raw: unknown,
  label: string,
  errors: string[],
): OrderCondition | null {
  if (!isRecord(raw)) {
    errors.push(`${label} must be an object.`);
    return null;
  }
  const field = raw.field;
  if (!isConditionField(field)) {
    errors.push(`${label} has unknown condition field ${String(field)}.`);
    return null;
  }
  switch (field) {
    case 'cargo': {
      const cargoId = typeof raw.cargoId === 'string' ? raw.cargoId.trim() : '';
      if (cargoId.length === 0) {
        errors.push(`${label} cargo condition needs a non-empty cargoId.`);
        return null;
      }
      const op = raw.op;
      if (!isCargoConditionOp(op)) {
        errors.push(`${label} cargo condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (op === 'has' || op === 'notHas') {
        if (raw.value !== undefined && raw.value !== null) {
          errors.push(`${label} cargo ${op} condition must not have a value.`);
          return null;
        }
        return { field: 'cargo', cargoId, op };
      }
      if (!isFiniteNumber(raw.value) || raw.value < 0) {
        errors.push(`${label} cargo ${op} condition needs a non-negative value.`);
        return null;
      }
      return { field: 'cargo', cargoId, op, value: raw.value };
    }
    case 'cash': {
      const op = raw.op;
      if (!isNumericConditionOp(op)) {
        errors.push(`${label} cash condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (!isFiniteNumber(raw.value)) {
        errors.push(`${label} cash condition needs a finite value.`);
        return null;
      }
      return { field: 'cash', op, value: raw.value };
    }
    case 'loadLevel': {
      const op = raw.op;
      if (!isNumericConditionOp(op)) {
        errors.push(`${label} load level condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (!isFiniteNumber(raw.value) || raw.value < 0 || raw.value > 100) {
        errors.push(`${label} load level condition needs a value from 0 to 100.`);
        return null;
      }
      return { field: 'loadLevel', op, value: raw.value };
    }
    case 'stopState': {
      if (!isStopState(raw.state)) {
        errors.push(`${label} stop state condition has unknown state ${String(raw.state)}.`);
        return null;
      }
      if (raw.negate !== undefined && typeof raw.negate !== 'boolean') {
        errors.push(`${label} stop state negate must be true or false.`);
        return null;
      }
      const condition: StopStateCondition = { field: 'stopState', state: raw.state };
      if (raw.negate === true) condition.negate = true;
      return condition;
    }
    case 'age': {
      const op = raw.op;
      if (!isNumericConditionOp(op)) {
        errors.push(`${label} vehicle age condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (!isFiniteNumber(raw.value) || raw.value < 0) {
        errors.push(`${label} vehicle age condition needs a non-negative value.`);
        return null;
      }
      return { field: 'age', op, value: raw.value };
    }
    case 'condition': {
      const op = raw.op;
      if (!isNumericConditionOp(op)) {
        errors.push(`${label} unit condition condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (!isFiniteNumber(raw.value) || raw.value < 0 || raw.value > 1) {
        errors.push(`${label} unit condition condition needs a value from 0 to 1.`);
        return null;
      }
      return { field: 'condition', op, value: raw.value };
    }
    case 'reliability': {
      const op = raw.op;
      if (!isNumericConditionOp(op)) {
        errors.push(`${label} reliability condition has unknown operator ${String(op)}.`);
        return null;
      }
      if (!isFiniteNumber(raw.value) || raw.value < 0 || raw.value > 1) {
        errors.push(`${label} reliability condition needs a value from 0 to 1.`);
        return null;
      }
      return { field: 'reliability', op, value: raw.value };
    }
    case 'needsService': {
      if (typeof raw.value !== 'boolean') {
        errors.push(`${label} needs-service condition must be true or false.`);
        return null;
      }
      return { field: 'needsService', value: raw.value };
    }
  }
}

function normalizeProgram(raw: unknown, errors: string[]): ConditionalOrderProgram {
  if (!isRecord(raw)) {
    errors.push('Conditional order program must be an object.');
    return { version: 1, orderCount: 0, rules: [], maxHopGuard: DEFAULT_MAX_HOP_GUARD };
  }
  if (raw.version !== CONDITIONAL_PROGRAM_VERSION) {
    errors.push(`Conditional order program version must be ${CONDITIONAL_PROGRAM_VERSION}.`);
  }
  const orderCount = raw.orderCount;
  if (!isNonNegativeInt(orderCount)) {
    errors.push('Conditional order program orderCount must be a non-negative integer.');
  }
  const safeOrderCount = isNonNegativeInt(orderCount) ? orderCount : 0;

  let maxHopGuard = DEFAULT_MAX_HOP_GUARD;
  if (raw.maxHopGuard !== undefined) {
    if (!isPositiveInt(raw.maxHopGuard) || raw.maxHopGuard > MAX_HOP_GUARD_LIMIT) {
      errors.push(
        `Conditional order program maxHopGuard must be an integer from 1 to ${MAX_HOP_GUARD_LIMIT}.`,
      );
    } else {
      maxHopGuard = raw.maxHopGuard;
    }
  }

  const rules: ConditionalOrderRule[] = [];
  if (!Array.isArray(raw.rules)) {
    errors.push('Conditional order program rules must be a list.');
    return { version: 1, orderCount: safeOrderCount, rules, maxHopGuard };
  }
  const ids = new Set<string>();
  const orderIndexes = new Set<number>();
  raw.rules.forEach((ruleRaw: unknown, ruleIndex: number) => {
    const ruleLabel = `Rule ${ruleIndex}`;
    if (!isRecord(ruleRaw)) {
      errors.push(`${ruleLabel} must be an object.`);
      return;
    }
    const id = typeof ruleRaw.id === 'string' ? ruleRaw.id.trim() : '';
    if (id.length === 0) {
      errors.push(`${ruleLabel} needs a non-empty id.`);
    } else if (ids.has(id)) {
      errors.push(`${ruleLabel} id ${id} is duplicated.`);
    } else {
      ids.add(id);
    }
    const orderIndex = ruleRaw.orderIndex;
    if (!isNonNegativeInt(orderIndex) || orderIndex >= safeOrderCount) {
      errors.push(`${ruleLabel} orderIndex must be an order index from 0 to ${Math.max(0, safeOrderCount - 1)}.`);
    } else if (orderIndexes.has(orderIndex)) {
      errors.push(`${ruleLabel} orderIndex ${orderIndex} is already used by another rule.`);
    } else {
      orderIndexes.add(orderIndex);
    }
    const safeOrderIndex = isNonNegativeInt(orderIndex) ? orderIndex : 0;

    const branches: ConditionalBranch[] = [];
    if (!Array.isArray(ruleRaw.branches) || ruleRaw.branches.length === 0) {
      errors.push(`${ruleLabel} needs at least one branch.`);
    } else {
      ruleRaw.branches.forEach((branchRaw: unknown, branchIndex: number) => {
        const branchLabel = `${ruleLabel} branch ${branchIndex}`;
        if (!isRecord(branchRaw)) {
          errors.push(`${branchLabel} must be an object.`);
          return;
        }
        const whenRaw = branchRaw.when;
        if (!Array.isArray(whenRaw) || whenRaw.length === 0) {
          errors.push(`${branchLabel} needs a non-empty when condition list.`);
          return;
        }
        const when: OrderCondition[] = [];
        let branchOk = true;
        whenRaw.forEach((conditionRaw: unknown, conditionIndex: number) => {
          const condition = normalizeCondition(
            conditionRaw,
            `${branchLabel} condition ${conditionIndex}`,
            errors,
          );
          if (condition) when.push(condition);
          else branchOk = false;
        });
        const target = normalizeTarget(
          branchRaw.target,
          safeOrderCount,
          `${branchLabel} target`,
          errors,
        );
        if (branchOk) branches.push({ when, target });
      });
    }

    let otherwise: ConditionalTarget | null = null;
    if (ruleRaw.otherwise !== undefined && ruleRaw.otherwise !== null) {
      otherwise = normalizeTarget(
        ruleRaw.otherwise,
        safeOrderCount,
        `${ruleLabel} otherwise`,
        errors,
      );
    }
    rules.push({ id, orderIndex: safeOrderIndex, branches, otherwise });
  });

  return { version: 1, orderCount: safeOrderCount, rules, maxHopGuard };
}

// Validate any saved or edited program and return a fresh JSON-safe copy plus all errors.
export function readSavedConditionalProgram(raw: unknown): ConditionalParseResult {
  const errors: string[] = [];
  const program = normalizeProgram(raw, errors);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, program };
}

export function conditionalProgramErrors(raw: unknown): string[] {
  const parsed = readSavedConditionalProgram(raw);
  return parsed.ok ? [] : parsed.errors;
}

export function validateConditionalProgram(raw: unknown): boolean {
  return conditionalProgramErrors(raw).length === 0;
}

// Validated JSON-safe copy for saving. Throws when the program is invalid.
export function serializeConditionalProgram(program: unknown): SavedConditionalProgram {
  const parsed = readSavedConditionalProgram(program);
  if (!parsed.ok) throw new Error(`Invalid conditional order program: ${parsed.errors.join(' ')}`);
  return parsed.program;
}

export function createConditionalProgram(
  orderCount: number,
  rules: readonly ConditionalOrderRule[] = [],
  maxHopGuard = DEFAULT_MAX_HOP_GUARD,
): ConditionalOrderProgram {
  const parsed = readSavedConditionalProgram({ version: 1, orderCount, rules, maxHopGuard });
  if (!parsed.ok) throw new Error(`Invalid conditional order program: ${parsed.errors.join(' ')}`);
  return parsed.program;
}

// --- Runtime evaluation ---

function validateContext(raw: unknown): ConditionalOrderContext {
  if (!isRecord(raw)) throw new Error('Conditional order context must be an object.');
  const errors: string[] = [];
  if (!isRecord(raw.cargo)) {
    errors.push('Conditional order context cargo must be an object.');
  } else {
    for (const [cargoId, amount] of Object.entries(raw.cargo)) {
      if (cargoId.trim().length === 0) errors.push('Conditional order context cargo ids must be non-empty.');
      if (!isFiniteNumber(amount) || amount < 0) {
        errors.push(`Conditional order context cargo ${cargoId} must be a non-negative finite amount.`);
      }
    }
  }
  if (!isFiniteNumber(raw.capacity) || raw.capacity < 0) {
    errors.push('Conditional order context capacity must be a non-negative finite number.');
  }
  if (!isFiniteNumber(raw.cash)) {
    errors.push('Conditional order context cash must be a finite number.');
  }
  if (!isStopState(raw.stopState)) {
    errors.push(`Conditional order context stopState must be one of ${STOP_STATES.join(', ')}.`);
  }
  if (raw.ageTicks !== undefined && (!isFiniteNumber(raw.ageTicks) || raw.ageTicks < 0)) {
    errors.push('Conditional order context ageTicks must be a non-negative finite number.');
  }
  if (
    raw.condition !== undefined &&
    (!isFiniteNumber(raw.condition) || raw.condition < 0 || raw.condition > 1)
  ) {
    errors.push('Conditional order context condition must be a number from 0 to 1.');
  }
  if (
    raw.reliability !== undefined &&
    (!isFiniteNumber(raw.reliability) || raw.reliability < 0 || raw.reliability > 1)
  ) {
    errors.push('Conditional order context reliability must be a number from 0 to 1.');
  }
  if (raw.needsService !== undefined && typeof raw.needsService !== 'boolean') {
    errors.push('Conditional order context needsService must be true or false.');
  }
  if (errors.length > 0) throw new Error(`Invalid conditional order context: ${errors.join(' ')}`);
  return raw as unknown as ConditionalOrderContext;
}

function clamp01(value: number): number {
  if (!isFiniteNumber(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export interface VehicleConditionValues {
  ageTicks: number;
  condition: number;
  reliability: number;
  needsService: boolean;
}

// Derive the four FLT-034 condition values from a vehicle: age is the oldest unit age in
// ticks, condition is the weakest unit condition 0..1, reliability is the caller-supplied
// effective vehicle reliability 0..1 (default 1) and a vehicle needs service when its
// weakest unit is below NEEDS_SERVICE_CONDITION_THRESHOLD or it has a needs-service alert.
export function vehicleConditionValues(vehicle: unknown, reliability = 1): VehicleConditionValues {
  const record = isRecord(vehicle) ? vehicle : {};
  const units = Array.isArray(record.units) ? record.units : [];
  let ageTicks = 0;
  let condition = 1;
  let hasUnit = false;
  for (const rawUnit of units) {
    if (!isRecord(rawUnit)) continue;
    hasUnit = true;
    if (isFiniteNumber(rawUnit.ageTicks) && rawUnit.ageTicks >= 0) {
      ageTicks = Math.max(ageTicks, rawUnit.ageTicks);
    }
    const unitCondition = isFiniteNumber(rawUnit.condition) ? clamp01(rawUnit.condition) : 0;
    condition = Math.min(condition, unitCondition);
  }
  if (!hasUnit) condition = 1;
  const alert = typeof record.alert === 'string' ? record.alert.toLowerCase() : '';
  const needsService =
    condition < NEEDS_SERVICE_CONDITION_THRESHOLD || alert.includes('needs service');
  return {
    ageTicks,
    condition,
    reliability: clamp01(reliability),
    needsService,
  };
}

// Copy a context and add vehicle condition values derived from the given vehicle.
export function withVehicleConditions(
  context: ConditionalOrderContext,
  vehicle: unknown,
  reliability = 1,
): ConditionalOrderContext {
  return { ...context, ...vehicleConditionValues(vehicle, reliability) };
}

function compareNumeric(actual: number, op: NumericConditionOp, expected: number): boolean {
  switch (op) {
    case 'atLeast':
      return actual >= expected;
    case 'atMost':
      return actual <= expected;
    case 'lessThan':
      return actual < expected;
    case 'moreThan':
      return actual > expected;
    case 'equals':
      return actual === expected;
  }
}

// Load level in percent, rounded to 2 decimals so comparisons are deterministic.
export function loadLevelPercent(cargo: Readonly<Record<string, number>>, capacity: number): number {
  if (!isFiniteNumber(capacity) || capacity <= 0) return 0;
  let units = 0;
  for (const amount of Object.values(cargo)) if (isFiniteNumber(amount) && amount > 0) units += amount;
  const percent = (units / capacity) * 100;
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100;
}

export function evaluateCondition(condition: OrderCondition, rawContext: ConditionalOrderContext): boolean {
  const context = validateContext(rawContext);
  switch (condition.field) {
    case 'cargo': {
      const amount = context.cargo[condition.cargoId] ?? 0;
      switch (condition.op) {
        case 'has':
          return amount > 0;
        case 'notHas':
          return amount <= 0;
        case 'atLeast':
          return amount >= (condition.value ?? 0);
        case 'atMost':
          return amount <= (condition.value ?? 0);
      }
    }
    case 'cash':
      return compareNumeric(context.cash, condition.op, condition.value);
    case 'loadLevel':
      return compareNumeric(
        loadLevelPercent(context.cargo, context.capacity),
        condition.op,
        condition.value,
      );
    case 'stopState':
      return condition.negate === true
        ? context.stopState !== condition.state
        : context.stopState === condition.state;
    case 'age':
      return compareNumeric(context.ageTicks ?? 0, condition.op, condition.value);
    case 'condition':
      return compareNumeric(context.condition ?? 1, condition.op, condition.value);
    case 'reliability':
      return compareNumeric(context.reliability ?? 1, condition.op, condition.value);
    case 'needsService':
      return (context.needsService ?? false) === condition.value;
  }
}

function resolveTarget(target: ConditionalTarget, orderIndex: number, orderCount: number): number | null {
  if (target === 'end') return null;
  if (target === 'next') return orderIndex + 1 < orderCount ? orderIndex + 1 : null;
  return target;
}

// Resolve one route order visit. Deterministic: same program, order index and context give
// the same target. Throws on an invalid program, order index or context.
export function resolveConditionalOrder(
  program: ConditionalOrderProgram,
  orderIndex: number,
  context: ConditionalOrderContext,
): ConditionalOrderResolution {
  const parsed = readSavedConditionalProgram(program);
  if (!parsed.ok) throw new Error(`Invalid conditional order program: ${parsed.errors.join(' ')}`);
  const validProgram = parsed.program;
  if (!isNonNegativeInt(orderIndex) || orderIndex >= validProgram.orderCount) {
    throw new Error(
      `Conditional order index must be from 0 to ${Math.max(0, validProgram.orderCount - 1)}.`,
    );
  }
  const validContext = validateContext(context);
  const rule = validProgram.rules.find((candidate) => candidate.orderIndex === orderIndex);
  if (!rule) {
    const next = orderIndex + 1 < validProgram.orderCount ? orderIndex + 1 : null;
    return {
      orderIndex,
      matchedRuleId: null,
      matchedBranchIndex: null,
      tookBranch: false,
      usedOtherwise: false,
      target: next,
      targetKind: next === null ? 'end' : 'order',
      selfLoop: next === orderIndex,
      branchResults: [],
    };
  }

  const branchResults: boolean[] = [];
  for (let i = 0; i < rule.branches.length; i++) {
    const branch = rule.branches[i];
    const matched = branch.when.every((condition) => evaluateCondition(condition, validContext));
    branchResults.push(matched);
    if (matched) {
      const target = resolveTarget(branch.target, orderIndex, validProgram.orderCount);
      return {
        orderIndex,
        matchedRuleId: rule.id,
        matchedBranchIndex: i,
        tookBranch: true,
        usedOtherwise: false,
        target,
        targetKind: target === null ? 'end' : 'order',
        selfLoop: target === orderIndex,
        branchResults,
      };
    }
  }

  if (rule.otherwise !== null) {
    const target = resolveTarget(rule.otherwise, orderIndex, validProgram.orderCount);
    return {
      orderIndex,
      matchedRuleId: rule.id,
      matchedBranchIndex: null,
      tookBranch: false,
      usedOtherwise: true,
      target,
      targetKind: target === null ? 'end' : 'order',
      selfLoop: target === orderIndex,
      branchResults,
    };
  }

  const next = orderIndex + 1 < validProgram.orderCount ? orderIndex + 1 : null;
  return {
    orderIndex,
    matchedRuleId: rule.id,
    matchedBranchIndex: null,
    tookBranch: false,
    usedOtherwise: false,
    target: next,
    targetKind: next === null ? 'end' : 'order',
    selfLoop: next === orderIndex,
    branchResults,
  };
}

function contextSignature(context: ConditionalOrderContext): string {
  const cargo = Object.keys(context.cargo)
    .sort()
    .map((cargoId) => [cargoId, context.cargo[cargoId]]);
  return JSON.stringify([
    cargo,
    context.capacity,
    context.cash,
    context.stopState,
    context.ageTicks ?? 0,
    context.condition ?? 1,
    context.reliability ?? 1,
    context.needsService ?? false,
  ]);
}

// Follow conditional branches across route orders with a loop guard.
// contextAt(orderIndex) supplies the context at each visit. A repeated (orderIndex, context)
// stops with 'loop'; exceeding maxHopGuard stops with 'loop-guard'.
export function simulateConditionalOrders(
  program: ConditionalOrderProgram,
  startOrderIndex: number,
  contextAt: (orderIndex: number) => ConditionalOrderContext,
  options: { maxHops?: number } = {},
): ConditionalSimulationResult {
  const parsed = readSavedConditionalProgram(program);
  if (!parsed.ok) throw new Error(`Invalid conditional order program: ${parsed.errors.join(' ')}`);
  const validProgram = parsed.program;
  if (typeof contextAt !== 'function') {
    throw new Error('Conditional order simulation needs a contextAt function.');
  }
  if (!isNonNegativeInt(startOrderIndex) || startOrderIndex >= validProgram.orderCount) {
    throw new Error(
      `Conditional order start index must be from 0 to ${Math.max(0, validProgram.orderCount - 1)}.`,
    );
  }
  const maxHops = options.maxHops ?? validProgram.maxHopGuard;
  if (!isPositiveInt(maxHops) || maxHops > MAX_HOP_GUARD_LIMIT) {
    throw new Error(`Conditional order maxHops must be an integer from 1 to ${MAX_HOP_GUARD_LIMIT}.`);
  }

  const steps: ConditionalSimulationStep[] = [];
  const visited: number[] = [];
  const seen = new Set<string>();
  let orderIndex: number | null = startOrderIndex;

  while (orderIndex !== null) {
    if (steps.length >= maxHops) {
      return { status: 'loop-guard', steps, visited, loopOrderIndex: orderIndex, hops: steps.length };
    }
    const context = validateContext(contextAt(orderIndex));
    const key = `${orderIndex}|${contextSignature(context)}`;
    if (seen.has(key)) {
      return { status: 'loop', steps, visited, loopOrderIndex: orderIndex, hops: steps.length };
    }
    seen.add(key);
    const resolution = resolveConditionalOrder(validProgram, orderIndex, context);
    steps.push({ orderIndex, resolution });
    visited.push(orderIndex);
    orderIndex = resolution.target;
  }

  return { status: 'end', steps, visited, loopOrderIndex: null, hops: steps.length };
}

// --- Editor display ---

function formatOp(op: NumericConditionOp): string {
  switch (op) {
    case 'atLeast':
      return 'at least';
    case 'atMost':
      return 'at most';
    case 'lessThan':
      return 'less than';
    case 'moreThan':
      return 'more than';
    case 'equals':
      return 'equals';
  }
}

export function formatCondition(condition: OrderCondition): string {
  switch (condition.field) {
    case 'cargo':
      switch (condition.op) {
        case 'has':
          return `${condition.cargoId} present`;
        case 'notHas':
          return `${condition.cargoId} absent`;
        case 'atLeast':
          return `${condition.cargoId} at least ${condition.value}`;
        case 'atMost':
          return `${condition.cargoId} at most ${condition.value}`;
      }
    case 'cash':
      return `cash ${formatOp(condition.op)} ${condition.value}`;
    case 'loadLevel':
      return `load level ${formatOp(condition.op)} ${condition.value}%`;
    case 'stopState':
      return condition.negate === true
        ? `stop state is not ${condition.state}`
        : `stop state is ${condition.state}`;
    case 'age':
      return `vehicle age ${formatOp(condition.op)} ${condition.value} ticks`;
    case 'condition':
      return `unit condition ${formatOp(condition.op)} ${condition.value}`;
    case 'reliability':
      return `reliability ${formatOp(condition.op)} ${condition.value}`;
    case 'needsService':
      return condition.value ? 'needs service' : 'does not need service';
  }
}

export function formatConditionalTarget(target: ConditionalTarget): string {
  if (target === 'next') return 'next order';
  if (target === 'end') return 'end of route';
  return `order ${target + 1}`;
}

// Rows for the order editor: one row per branch and one fallback row per rule. Plain data, no UI.
export function conditionalOrderEditorRows(program: ConditionalOrderProgram): ConditionalEditorRow[] {
  const parsed = readSavedConditionalProgram(program);
  if (!parsed.ok) throw new Error(`Invalid conditional order program: ${parsed.errors.join(' ')}`);
  const rows: ConditionalEditorRow[] = [];
  for (const rule of [...parsed.program.rules].sort((a, b) => a.orderIndex - b.orderIndex)) {
    rule.branches.forEach((branch, branchIndex) => {
      const conditionText = branch.when.map(formatCondition).join(' and ');
      const targetText = formatConditionalTarget(branch.target);
      rows.push({
        ruleId: rule.id,
        orderIndex: rule.orderIndex,
        kind: 'branch',
        branchIndex,
        conditionText,
        targetText,
        label: `Order ${rule.orderIndex + 1}: if ${conditionText} -> ${targetText}`,
        summary: `If ${conditionText}, go to ${targetText}.`,
      });
    });
    const fallback = rule.otherwise ?? 'next';
    const fallbackText = formatConditionalTarget(fallback);
    rows.push({
      ruleId: rule.id,
      orderIndex: rule.orderIndex,
      kind: 'otherwise',
      branchIndex: null,
      conditionText: 'otherwise',
      targetText: fallbackText,
      label: `Order ${rule.orderIndex + 1}: otherwise -> ${fallbackText}`,
      summary: `Otherwise go to ${fallbackText}.`,
    });
  }
  return rows;
}
