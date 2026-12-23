import { CARGO_TYPES } from '../../../data/cargoTypes';
import {
  CARGO_CONDITION_OPS,
  CONDITION_FIELDS,
  NUMERIC_CONDITION_OPS,
  STOP_STATES,
  conditionalOrderEditorRows,
  formatCondition,
  formatConditionalTarget,
  readSavedConditionalProgram,
  type ConditionalOrderProgram,
  type ConditionalOrderRule,
  type ConditionalTarget,
  type ConditionField,
  type OrderCondition,
} from '../../../sim/fleet/conditionalOrders';
import {
  DEFAULT_ORDER_RULE,
  getOrderRuleInfo,
  getOrderRuleOptions,
  orderRuleErrors,
  orderRuleSummary,
  readSavedOrderRule,
  type OrderRuleOption,
} from '../../../sim/fleet/orders';
import { validateRoutePlan, type RoutePlan } from '../../../sim/routes/plans';
import { isOrderLoadRule, type OrderLoadRule, type RouteOrder } from '../../../sim/routes/types';
import type { OrderStatus, TileCoord } from '../../../sim/types';
import type {
  OrderEditorCargoOption,
  OrderEditorConditionalView,
  OrderEditorOrderView,
  OrderEditorStopOption,
  OrderEditorView,
  OrderEditorViewInput,
} from './types';

// --- Stops and cargo options ---

// Default cargo picker entries from the live cargo catalog.
export function defaultOrderEditorCargoOptions(): OrderEditorCargoOption[] {
  return CARGO_TYPES.map((cargo) => ({ id: cargo.id, name: cargo.name }));
}

// --- View models and pure builders ---

const CONDITION_FIELD_LABELS: Record<ConditionField, string> = {
  cargo: 'Cargo',
  cash: 'Cash',
  loadLevel: 'Load level (%)',
  stopState: 'Stop state',
  age: 'Vehicle age (ticks)',
  condition: 'Unit condition (0-1)',
  reliability: 'Reliability (0-1)',
  needsService: 'Needs service',
};

const NUMERIC_OP_LABELS: Record<string, string> = {
  atLeast: 'at least',
  atMost: 'at most',
  lessThan: 'less than',
  moreThan: 'more than',
  equals: 'equals',
};

const CARGO_OP_LABELS: Record<string, string> = {
  has: 'has',
  notHas: 'does not have',
  atLeast: 'at least',
  atMost: 'at most',
};

const STOP_STATE_LABELS: Record<string, string> = {
  open: 'open',
  closed: 'closed',
  hasCargo: 'has cargo',
  empty: 'empty',
  full: 'full',
  blocked: 'blocked',
};

// Parse a conditional program into a fresh copy whose orderCount matches the plan. Invalid or
// empty programs become null, like readSavedConditionalProgram and plans.ts do.
export function cloneConditionalProgram(raw: unknown, orderCount: number): ConditionalOrderProgram | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return null;
  const parsed = readSavedConditionalProgram({ ...raw, orderCount });
  if (!parsed.ok || parsed.program.rules.length === 0) return null;
  return parsed.program;
}

export function copyConditionalProgram(program: ConditionalOrderProgram | null): ConditionalOrderProgram | null {
  if (!program) return null;
  const parsed = readSavedConditionalProgram(program);
  return parsed.ok && parsed.program.rules.length > 0 ? parsed.program : null;
}

function cloneCondition(condition: OrderCondition): OrderCondition {
  return { ...condition };
}

export function parseConditionalTargetValue(value: string): ConditionalTarget | null {
  if (value === 'next' || value === 'end') return value;
  if (value.trim() === '') return null;
  const index = Number(value);
  return Number.isInteger(index) && index >= 0 ? index : null;
}

export function nextConditionalRuleId(rules: readonly ConditionalOrderRule[]): string {
  const used = new Set(rules.map((rule) => rule.id));
  for (let n = 1; ; n++) {
    const id = `rule-${n}`;
    if (!used.has(id)) return id;
  }
}

// --- Internal copy helpers ---

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function describe(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// Independent copy of a route plan. Raw field values stay as they are, so validation helpers
// can report bad saved fields instead of the copy hiding them.
export function clonePlan(raw: unknown): RoutePlan {
  if (!isRecord(raw)) throw new TypeError('Order editor needs a route plan.');
  const rawOrders = Array.isArray(raw.orders) ? raw.orders : [];
  const orders = rawOrders.map((item) => {
    const order = isRecord(item) ? item : {};
    const tile = isRecord(order.tile) ? order.tile : {};
    const copy: Record<string, unknown> = {
      id: order.id,
      stopId: order.stopId,
      tile: { x: tile.x, y: tile.y },
      load: order.load,
      status: order.status,
      ghostTicks: order.ghostTicks,
      waitTicks: order.waitTicks,
      cargoId: order.cargoId === undefined ? null : order.cargoId,
    };
    if (order.target !== undefined) copy.target = order.target;
    return copy as unknown as RouteOrder;
  });
  return {
    id: raw.id,
    name: raw.name,
    transport: raw.transport,
    groupId: raw.groupId === undefined ? null : raw.groupId,
    orders,
  } as unknown as RoutePlan;
}

export function copyStops(input: readonly OrderEditorStopOption[] | undefined): OrderEditorStopOption[] {
  if (!Array.isArray(input)) return [];
  const out: OrderEditorStopOption[] = [];
  for (const raw of input) {
    if (!isRecord(raw) || typeof raw.id !== 'number' || !Number.isInteger(raw.id)) continue;
    if (raw.id <= 0) continue;
    const tile = isRecord(raw.tile) ? raw.tile : {};
    out.push({
      id: raw.id,
      name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : `Stop #${raw.id}`,
      tile: {
        x: typeof tile.x === 'number' ? tile.x : 0,
        y: typeof tile.y === 'number' ? tile.y : 0,
      },
    });
  }
  return out;
}

export function copyCargoOptions(
  input: readonly OrderEditorCargoOption[] | undefined,
): OrderEditorCargoOption[] {
  const source = Array.isArray(input) ? input : defaultOrderEditorCargoOptions();
  const out: OrderEditorCargoOption[] = [];
  for (const raw of source) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.trim() === '') continue;
    out.push({
      id: raw.id,
      name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name : raw.id,
    });
  }
  return out;
}

// Next free order id for a plan: highest positive order id plus one, at least 1.
export function nextOrderId(plan: unknown): number {
  const orders = isRecord(plan) && Array.isArray(plan.orders) ? plan.orders : [];
  let max = 0;
  for (const order of orders) {
    if (!isRecord(order)) continue;
    const id = order.id;
    if (typeof id === 'number' && Number.isInteger(id) && id > max) max = id;
  }
  return max + 1;
}

// --- View builder ---

export function buildOrderEditorView(input: OrderEditorViewInput): OrderEditorView {
  if (!isRecord(input)) throw new TypeError('Order editor needs a route plan.');
  const plan = clonePlan(input.route);
  const planCheck = validateRoutePlan(plan);
  const stops = copyStops(input.stops);
  const depots = copyStops(input.depots);
  const cargoOptions = copyCargoOptions(input.cargoOptions);
  const includeTransfer = input.includeTransfer === true;

  const ruleOptions: OrderRuleOption[] = getOrderRuleOptions(includeTransfer);
  const listed = new Set<string>(ruleOptions.map((option) => option.rule));
  for (const order of plan.orders) {
    const load = isRecord(order) ? order.load : undefined;
    if (!isOrderLoadRule(load) || listed.has(load)) continue;
    const info = getOrderRuleInfo(load);
    ruleOptions.push({
      rule: load,
      label: info.label,
      description: info.description,
      usesWaitTicks: info.usesWaitTicks,
      allowsCargoFilter: info.allowsCargoFilter,
    });
    listed.add(load);
  }

  const conditionalProgram = cloneConditionalProgram(input.conditionalOrders, plan.orders.length);

  const orders: OrderEditorOrderView[] = plan.orders.map((rawOrder, index) => {
    const raw: Record<string, unknown> = isRecord(rawOrder) ? rawOrder : {};
    const isDepot = raw.target === 'depot';
    const errors = orderRuleErrors(rawOrder);
    if (isDepot && raw.load !== 'noLoad') {
      errors.push('Depot orders cannot be combined with load rules.');
    }
    const load: OrderLoadRule = isDepot ? 'noLoad' : isOrderLoadRule(raw.load) ? raw.load : DEFAULT_ORDER_RULE;
    const info = getOrderRuleInfo(load);
    let summary: string;
    if (isDepot) {
      summary = 'Go to depot';
    } else if (errors.length === 0) {
      try {
        summary = orderRuleSummary(rawOrder);
      } catch {
        summary = info.label;
      }
    } else {
      summary = `Invalid rule: ${describe(raw.load)}`;
    }
    let parsed = readSavedOrderRule(rawOrder);
    if (!parsed.ok) parsed = { ok: true, rule: { load: DEFAULT_ORDER_RULE, waitTicks: 0, cargoId: null } };
    const waitTicks = parsed.rule.waitTicks;
    const cargoId = parsed.rule.cargoId;
    let cargoName: string | null = null;
    if (cargoId !== null) {
      cargoName = cargoOptions.find((cargo) => cargo.id === cargoId)?.name ?? cargoId;
    }
    const stopId = typeof raw.stopId === 'number' ? raw.stopId : 0;
    const stop = isDepot
      ? depots.find((option) => option.id === stopId)
      : stops.find((option) => option.id === stopId);
    const stopName = stop
      ? stop.name
      : isDepot
        ? `Depot #${describe(raw.stopId)}`
        : `Stop #${describe(raw.stopId)}`;
    const tileRaw = isRecord(raw.tile) ? raw.tile : {};
    const tile: TileCoord = {
      x: typeof tileRaw.x === 'number' ? tileRaw.x : 0,
      y: typeof tileRaw.y === 'number' ? tileRaw.y : 0,
    };
    const status: OrderStatus =
      raw.status === 'active' || raw.status === 'ghost' || raw.status === 'invalid'
        ? raw.status
        : 'active';
    const orderId = typeof raw.id === 'number' ? raw.id : 0;
    return {
      index,
      orderId,
      stopId,
      stopName,
      tile,
      target: isDepot ? 'depot' : 'stop',
      isDepot,
      status,
      load,
      loadLabel: isDepot ? 'Depot' : info.label,
      description: isDepot ? 'Drive to this depot and park.' : info.description,
      summary,
      usesWaitTicks: isDepot ? false : info.usesWaitTicks,
      allowsCargoFilter: isDepot ? false : info.allowsCargoFilter,
      waitTicks,
      cargoId,
      cargoName,
      isFirst: index === 0,
      isLast: index === plan.orders.length - 1,
      valid: errors.length === 0,
      errors,
    };
  });

  const valid = planCheck.ok && orders.every((order) => order.valid);
  return {
    routeId: typeof plan.id === 'number' ? plan.id : 0,
    routeName: typeof plan.name === 'string' && plan.name.trim() !== '' ? plan.name : `Route #${String(plan.id)}`,
    transport: plan.transport,
    orders,
    count: orders.length,
    conditional: buildConditionalView(conditionalProgram, orders),
    ruleOptions: ruleOptions.map((option) => ({ ...option })),
    stops: stops.map((stop) => ({ ...stop, tile: { x: stop.tile.x, y: stop.tile.y } })),
    depots: depots.map((depot) => ({ ...depot, tile: { x: depot.tile.x, y: depot.tile.y } })),
    cargoOptions: cargoOptions.map((cargo) => ({ ...cargo })),
    canAdd: stops.length > 0,
    canAddDepot: depots.length > 0,
    valid,
    errors: [...planCheck.errors],
  };
}

function buildConditionalView(
  program: ConditionalOrderProgram | null,
  orders: readonly OrderEditorOrderView[],
): OrderEditorConditionalView {
  const orderOptions = orders.map((order) => ({
    index: order.index,
    label: `${order.index + 1}. ${order.stopName}`,
  }));
  const fields = CONDITION_FIELDS.map((field) => ({ value: field, label: CONDITION_FIELD_LABELS[field] }));
  const numericOps = NUMERIC_CONDITION_OPS.map((op) => ({ value: op, label: NUMERIC_OP_LABELS[op] ?? op }));
  const cargoOps = CARGO_CONDITION_OPS.map((op) => ({ value: op, label: CARGO_OP_LABELS[op] ?? op }));
  const stopStates = STOP_STATES.map((state) => ({ value: state, label: STOP_STATE_LABELS[state] ?? state }));
  if (!program) {
    return { rules: [], rows: [], orderOptions, fields, numericOps, cargoOps, stopStates };
  }
  const rows = conditionalOrderEditorRows(program);
  const rules = [...program.rules]
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map((rule) => {
      const order = orders[rule.orderIndex];
      const orderLabel = order
        ? `${rule.orderIndex + 1}. ${order.stopName}`
        : `Order ${rule.orderIndex + 1}`;
      return {
        ruleId: rule.id,
        orderIndex: rule.orderIndex,
        orderLabel,
        branches: rule.branches.map((branch, branchIndex) => {
          const conditionText = branch.when.map(formatCondition).join(' and ');
          const targetText = formatConditionalTarget(branch.target);
          return {
            branchIndex,
            conditions: branch.when.map(cloneCondition),
            conditionText,
            target: branch.target,
            targetText,
            label: `If ${conditionText} -> ${targetText}`,
          };
        }),
        otherwise: rule.otherwise,
        otherwiseText: formatConditionalTarget(rule.otherwise ?? 'next'),
      };
    });
  return { rules, rows, orderOptions, fields, numericOps, cargoOps, stopStates };
}
