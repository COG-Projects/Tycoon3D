import { CARGO_TYPES } from '../../data/cargoTypes';
import type { TransportKind } from '../../sim/fleet/types';
import {
  DEFAULT_ORDER_RULE,
  getOrderRuleInfo,
  getOrderRuleOptions,
  orderRuleErrors,
  orderRuleSummary,
  readSavedOrderRule,
  updateOrderRule,
  type OrderRuleOption,
  type SavedOrderRule,
} from '../../sim/fleet/orders';
import {
  CARGO_CONDITION_OPS,
  CONDITION_FIELDS,
  NUMERIC_CONDITION_OPS,
  STOP_STATES,
  conditionalOrderEditorRows,
  formatCondition,
  formatConditionalTarget,
  isConditionField,
  readSavedConditionalProgram,
  type ConditionalBranch,
  type ConditionalEditorRow,
  type ConditionalOrderProgram,
  type ConditionalOrderRule,
  type ConditionalTarget,
  type ConditionField,
  type OrderCondition,
} from '../../sim/fleet/conditionalOrders';
import {
  addPlanOrder,
  copyRouteOrder,
  movePlanOrder,
  reconcileRouteConditionalOrders,
  removePlanOrder,
  updatePlanOrder,
  validateRoutePlan,
} from '../../sim/routes/plans';
import type { RoutePlan } from '../../sim/routes/plans';
import { isOrderLoadRule } from '../../sim/routes/types';
import type { OrderLoadRule, OrderTargetKind, Route, RouteOrder } from '../../sim/routes/types';
import type { OrderStatus, TileCoord } from '../../sim/types';

// UI-003 order editor with full load rules. Plain TypeScript and DOM APIs only, no Three.js.
//
// The editor shows one route order plan. It lets the player add stops, remove stops, move stops
// up and down and edit the load rule fields (load rule, wait ticks, cargo filter). All rule text
// and rule validation comes from FLT-004 (sim/fleet/orders.ts) and all plan edits come from
// FLT-003 (sim/routes/plans.ts). The panel never changes game state by itself: every edit runs
// through a validated pure plan helper, then calls the connected action callback with the
// request. A failed helper check or a failed action shows the validation errors in the panel
// and keeps the old plan. View builders are pure and copy what they return.

// --- Stops and cargo options ---

export interface OrderEditorStopOption {
  readonly id: number;
  readonly name: string;
  readonly tile: TileCoord;
}

export interface OrderEditorCargoOption {
  readonly id: string;
  readonly name: string;
}

// Default cargo picker entries from the live cargo catalog.
export function defaultOrderEditorCargoOptions(): OrderEditorCargoOption[] {
  return CARGO_TYPES.map((cargo) => ({ id: cargo.id, name: cargo.name }));
}

// --- View models ---

export interface OrderEditorOrderView {
  readonly index: number;
  readonly orderId: number;
  readonly stopId: number;
  readonly stopName: string;
  readonly tile: TileCoord;
  readonly target: OrderTargetKind;
  readonly isDepot: boolean;
  readonly status: OrderStatus;
  readonly load: OrderLoadRule;
  readonly loadLabel: string;
  readonly description: string;
  // One-line rule text from FLT-004, for example 'Load if available (grain)' or 'Wait 40 ticks'.
  readonly summary: string;
  readonly usesWaitTicks: boolean;
  readonly allowsCargoFilter: boolean;
  readonly waitTicks: number;
  readonly cargoId: string | null;
  readonly cargoName: string | null;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly valid: boolean;
  readonly errors: readonly string[];
}

// FLT-034 conditional order authoring view. Each rule is attached to one order and has one
// or more branch rows plus an optional otherwise target.
export interface OrderEditorConditionalOption {
  readonly value: string;
  readonly label: string;
}

export interface OrderEditorConditionalBranchView {
  readonly branchIndex: number;
  readonly conditions: readonly OrderCondition[];
  readonly conditionText: string;
  readonly target: ConditionalTarget;
  readonly targetText: string;
  readonly label: string;
}

export interface OrderEditorConditionalRuleView {
  readonly ruleId: string;
  readonly orderIndex: number;
  readonly orderLabel: string;
  readonly branches: readonly OrderEditorConditionalBranchView[];
  readonly otherwise: ConditionalTarget | null;
  readonly otherwiseText: string;
}

export interface OrderEditorConditionalView {
  readonly rules: readonly OrderEditorConditionalRuleView[];
  readonly rows: readonly ConditionalEditorRow[];
  readonly orderOptions: readonly { readonly index: number; readonly label: string }[];
  readonly fields: readonly OrderEditorConditionalOption[];
  readonly numericOps: readonly OrderEditorConditionalOption[];
  readonly cargoOps: readonly OrderEditorConditionalOption[];
  readonly stopStates: readonly OrderEditorConditionalOption[];
}

export interface OrderEditorView {
  readonly routeId: number;
  readonly routeName: string;
  readonly transport: TransportKind;
  readonly orders: readonly OrderEditorOrderView[];
  readonly count: number;
  // Conditional rules of the route, if any, with branch rows and authoring choices.
  readonly conditional: OrderEditorConditionalView;
  // Rule choices for the picker. The five base rules come first. 'transfer' is added when
  // includeTransfer is true, and any rule already used by an order is always listed.
  readonly ruleOptions: readonly OrderRuleOption[];
  readonly stops: readonly OrderEditorStopOption[];
  // Depot targets that can be added with a Go To depot order.
  readonly depots: readonly OrderEditorStopOption[];
  readonly cargoOptions: readonly OrderEditorCargoOption[];
  // True when the stop picker has at least one stop to add.
  readonly canAdd: boolean;
  // True when the depot picker has at least one depot target to add.
  readonly canAddDepot: boolean;
  readonly valid: boolean;
  readonly errors: readonly string[];
}

export interface OrderEditorViewInput {
  readonly route: RoutePlan | Route;
  readonly stops?: readonly OrderEditorStopOption[];
  readonly depots?: readonly OrderEditorStopOption[];
  readonly cargoOptions?: readonly OrderEditorCargoOption[];
  readonly includeTransfer?: boolean;
  // Conditional program to show and edit. Its orderCount is taken from the plan.
  readonly conditionalOrders?: ConditionalOrderProgram | null;
}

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
function cloneConditionalProgram(raw: unknown, orderCount: number): ConditionalOrderProgram | null {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return null;
  const parsed = readSavedConditionalProgram({ ...raw, orderCount });
  if (!parsed.ok || parsed.program.rules.length === 0) return null;
  return parsed.program;
}

function copyConditionalProgram(program: ConditionalOrderProgram | null): ConditionalOrderProgram | null {
  if (!program) return null;
  const parsed = readSavedConditionalProgram(program);
  return parsed.ok && parsed.program.rules.length > 0 ? parsed.program : null;
}

function cloneCondition(condition: OrderCondition): OrderCondition {
  return { ...condition };
}

function parseConditionalTargetValue(value: string): ConditionalTarget | null {
  if (value === 'next' || value === 'end') return value;
  if (value.trim() === '') return null;
  const index = Number(value);
  return Number.isInteger(index) && index >= 0 ? index : null;
}

function nextConditionalRuleId(rules: readonly ConditionalOrderRule[]): string {
  const used = new Set(rules.map((rule) => rule.id));
  for (let n = 1; ; n++) {
    const id = `rule-${n}`;
    if (!used.has(id)) return id;
  }
}

// --- Internal copy helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// Independent copy of a route plan. Raw field values stay as they are, so validation helpers
// can report bad saved fields instead of the copy hiding them.
function clonePlan(raw: unknown): RoutePlan {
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

function copyStops(input: readonly OrderEditorStopOption[] | undefined): OrderEditorStopOption[] {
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

function copyCargoOptions(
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

// --- Actions (callbacks) ---

// An action returns nothing when it succeeds, or { ok: false, error } to refuse the edit.
export type OrderEditorOutcome = { ok: boolean; error?: string } | void;

export interface OrderEditorRulePatch {
  readonly load?: unknown;
  readonly waitTicks?: unknown;
  readonly cargoId?: unknown;
}

export interface OrderAddRequest {
  readonly routeId: number;
  readonly index: number;
  readonly order: RouteOrder;
  readonly plan: RoutePlan;
}

export interface OrderRemoveRequest {
  readonly routeId: number;
  readonly index: number;
  readonly order: RouteOrder;
  readonly plan: RoutePlan;
}

export interface OrderMoveRequest {
  readonly routeId: number;
  readonly fromIndex: number;
  readonly toIndex: number;
  readonly orderId: number;
  readonly plan: RoutePlan;
}

export interface OrderUpdateRequest {
  readonly routeId: number;
  readonly index: number;
  readonly orderId: number;
  // The fields the player changed.
  readonly patch: OrderEditorRulePatch;
  // The complete validated rule after the edit, with rule defaults applied.
  readonly rule: SavedOrderRule;
  readonly order: RouteOrder;
  readonly plan: RoutePlan;
}

export interface OrderConditionalRequest {
  readonly routeId: number;
  // Complete validated program after the edit, or null when no rules remain.
  readonly program: ConditionalOrderProgram | null;
  // Program before the edit, or null.
  readonly previous: ConditionalOrderProgram | null;
  readonly plan: RoutePlan;
}

export interface OrderEditorActions {
  onAddOrder?: (request: OrderAddRequest) => OrderEditorOutcome;
  onRemoveOrder?: (request: OrderRemoveRequest) => OrderEditorOutcome;
  onMoveOrder?: (request: OrderMoveRequest) => OrderEditorOutcome;
  onUpdateOrder?: (request: OrderUpdateRequest) => OrderEditorOutcome;
  onUpdateConditional?: (request: OrderConditionalRequest) => OrderEditorOutcome;
}

export interface OrderEditorInput {
  readonly route: RoutePlan | Route;
  readonly stops?: readonly OrderEditorStopOption[];
  readonly depots?: readonly OrderEditorStopOption[];
  readonly cargoOptions?: readonly OrderEditorCargoOption[];
  readonly includeTransfer?: boolean;
  // Conditional program shown in the Conditional section. Null clears the section.
  readonly conditionalOrders?: ConditionalOrderProgram | null;
  // Rule for a newly added stop. Default: 'load'.
  readonly defaultRule?: OrderLoadRule;
  // Id allocator for a newly added stop order. Default: nextOrderId(plan).
  readonly allocateOrderId?: () => number;
}

export interface OrderEditorMessage {
  readonly kind: 'error' | 'info';
  readonly text: string;
  readonly errors: readonly string[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// --- Panel ---

export class OrderEditorPanel {
  readonly id = 'orderEditor';

  private readonly actions: OrderEditorActions;
  private root: HTMLElement | null = null;
  private plan: RoutePlan | null = null;
  private view: OrderEditorView | null = null;
  private message: OrderEditorMessage | null = null;
  private stops: OrderEditorStopOption[] = [];
  private depots: OrderEditorStopOption[] = [];
  private cargoOptions: OrderEditorCargoOption[] = [];
  private includeTransfer = false;
  private defaultRule: OrderLoadRule = DEFAULT_ORDER_RULE;
  private allocateOrderId: (() => number) | null = null;
  private selectedStopId: number | null = null;
  private selectedDepotId: number | null = null;
  private conditional: ConditionalOrderProgram | null = null;

  constructor(actions: OrderEditorActions = {}) {
    this.actions = { ...actions };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Order editor needs a root element.');
    }
    // Mounting again keeps one set of listeners: the same root just re-renders, a new root
    // takes over after the old root is cleared and detached.
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
        this.root.removeEventListener('change', this.onChange);
      }
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      if (typeof this.root.removeEventListener === 'function') {
        this.root.removeEventListener('click', this.onClick);
        this.root.removeEventListener('change', this.onChange);
      }
      this.root.replaceChildren();
    }
    this.root = null;
  }

  // New route plan and picker data from the game. The panel copies the plan and never changes
  // the input.
  update(input: OrderEditorInput): void {
    if (!isRecord(input)) throw new TypeError('Order editor needs a route plan.');
    this.plan = clonePlan(input.route);
    this.stops = copyStops(input.stops);
    this.depots = copyStops(input.depots);
    this.cargoOptions = copyCargoOptions(input.cargoOptions);
    this.includeTransfer = input.includeTransfer === true;
    this.conditional = cloneConditionalProgram(input.conditionalOrders, this.plan.orders.length);
    this.defaultRule = isOrderLoadRule(input.defaultRule) ? input.defaultRule : DEFAULT_ORDER_RULE;
    this.allocateOrderId = typeof input.allocateOrderId === 'function' ? input.allocateOrderId : null;
    this.selectedStopId = null;
    this.selectedDepotId = null;
    this.message = null;
    this.render();
  }

  getView(): OrderEditorView | null {
    return this.view;
  }

  getMessage(): OrderEditorMessage | null {
    return this.message ? { ...this.message, errors: [...this.message.errors] } : null;
  }

  getPlan(): RoutePlan | null {
    return this.plan ? clonePlan(this.plan) : null;
  }

  getSelectedStopId(): number | null {
    return this.selectedStopId;
  }

  getSelectedDepotId(): number | null {
    return this.selectedDepotId;
  }

  // Conditional program currently shown in the editor, or null when there are no rules.
  getConditionalOrders(): ConditionalOrderProgram | null {
    return copyConditionalProgram(this.conditional);
  }

  // --- Conditional edits (FLT-034) ---

  // Add a rule to the chosen order, or to the first order without a rule. The new rule starts
  // with one branch: needs service -> next order.
  addConditionalRule(orderIndex?: number): boolean {
    const plan = this.plan;
    if (!plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    const count = plan.orders.length;
    if (count === 0) {
      this.fail(['Add an order before adding a conditional rule.']);
      return false;
    }
    const current = this.conditional;
    const existing = current?.rules ?? [];
    const used = new Set(existing.map((rule) => rule.orderIndex));
    let target = orderIndex;
    if (target === undefined) {
      target = -1;
      for (let i = 0; i < count; i++) {
        if (!used.has(i)) {
          target = i;
          break;
        }
      }
      if (target === -1) {
        this.fail(['Every order already has a conditional rule.']);
        return false;
      }
    }
    if (!Number.isInteger(target) || target < 0 || target >= count) {
      this.fail([`Order index ${describe(target)} is out of range.`]);
      return false;
    }
    if (used.has(target)) {
      this.fail([`Order ${target + 1} already has a conditional rule.`]);
      return false;
    }
    const id = nextConditionalRuleId(existing);
    const rule: ConditionalOrderRule = {
      id,
      orderIndex: target,
      branches: [{ when: [{ field: 'needsService', value: true }], target: 'next' }],
      otherwise: null,
    };
    return this.commitConditional([...existing, rule]);
  }

  // Delete a rule by id. Removing the last rule clears the route program.
  removeConditionalRule(ruleId: string): boolean {
    const current = this.conditional;
    if (!current) {
      this.fail(['No conditional rules on this route.']);
      return false;
    }
    if (!current.rules.some((rule) => rule.id === ruleId)) {
      this.fail([`Unknown conditional rule: ${describe(ruleId)}.`]);
      return false;
    }
    return this.commitConditional(current.rules.filter((rule) => rule.id !== ruleId));
  }

  // Add a branch to a rule. Without a condition it adds a needs-service -> next branch.
  addConditionalBranch(ruleId: string, condition?: unknown): boolean {
    const raw = condition === undefined ? { field: 'needsService', value: true } : condition;
    const branch: ConditionalBranch = { when: [raw as OrderCondition], target: 'next' };
    return this.mutateConditionalRule(ruleId, (rule) => ({
      ...rule,
      branches: [...rule.branches, branch],
    }));
  }

  // Delete one branch of a rule. A rule keeps at least one branch.
  removeConditionalBranch(ruleId: string, branchIndex: number): boolean {
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    if (!Number.isInteger(branchIndex) || branchIndex < 0 || branchIndex >= rule.branches.length) {
      this.fail([`Branch index ${describe(branchIndex)} is out of range.`]);
      return false;
    }
    if (rule.branches.length <= 1) {
      this.fail(['A conditional rule needs at least one branch.']);
      return false;
    }
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      branches: current.branches.filter((_, index) => index !== branchIndex),
    }));
  }

  // Add an AND condition to a branch. Without a condition it adds needs service = true.
  addConditionalCondition(ruleId: string, branchIndex: number, condition?: unknown): boolean {
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    if (!Number.isInteger(branchIndex) || branchIndex < 0 || branchIndex >= rule.branches.length) {
      this.fail([`Branch index ${describe(branchIndex)} is out of range.`]);
      return false;
    }
    const raw = condition === undefined ? { field: 'needsService', value: true } : condition;
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      branches: current.branches.map((branch, index) =>
        index === branchIndex
          ? { ...branch, when: [...branch.when, raw as OrderCondition] }
          : branch,
      ),
    }));
  }

  // Remove one condition from a branch. A branch keeps at least one condition.
  removeConditionalCondition(ruleId: string, branchIndex: number, conditionIndex: number): boolean {
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    const branch = rule.branches[branchIndex];
    if (!branch) {
      this.fail([`Branch index ${describe(branchIndex)} is out of range.`]);
      return false;
    }
    if (!Number.isInteger(conditionIndex) || conditionIndex < 0 || conditionIndex >= branch.when.length) {
      this.fail([`Condition index ${describe(conditionIndex)} is out of range.`]);
      return false;
    }
    if (branch.when.length <= 1) {
      this.fail(['A branch needs at least one condition.']);
      return false;
    }
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      branches: current.branches.map((item, index) =>
        index === branchIndex
          ? { ...item, when: item.when.filter((_, at) => at !== conditionIndex) }
          : item,
      ),
    }));
  }

  // Change one condition. Changing the field resets it to that field's default condition and
  // then applies the rest of the patch. Invalid patches show validation errors.
  updateConditionalCondition(
    ruleId: string,
    branchIndex: number,
    conditionIndex: number,
    patch: unknown,
  ): boolean {
    if (!isRecord(patch)) {
      this.fail(['Condition patch must be an object.']);
      return false;
    }
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    const branch = rule.branches[branchIndex];
    if (!branch) {
      this.fail([`Branch index ${describe(branchIndex)} is out of range.`]);
      return false;
    }
    const existing = branch.when[conditionIndex];
    if (!existing) {
      this.fail([`Condition index ${describe(conditionIndex)} is out of range.`]);
      return false;
    }
    let next: Record<string, unknown>;
    const fieldPatch = patch.field;
    if (isConditionField(fieldPatch) && fieldPatch !== existing.field) {
      next = { ...this.defaultConditionForField(fieldPatch), ...patch };
    } else {
      next = { ...existing, ...patch };
    }
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      branches: current.branches.map((item, index) =>
        index === branchIndex
          ? {
              ...item,
              when: item.when.map((condition, at) =>
                at === conditionIndex ? (next as unknown as OrderCondition) : condition,
              ),
            }
          : item,
      ),
    }));
  }

  // Set the target of one branch.
  setConditionalTarget(ruleId: string, branchIndex: number, target: unknown): boolean {
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    if (!Number.isInteger(branchIndex) || branchIndex < 0 || branchIndex >= rule.branches.length) {
      this.fail([`Branch index ${describe(branchIndex)} is out of range.`]);
      return false;
    }
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      branches: current.branches.map((branch, index) =>
        index === branchIndex ? { ...branch, target: target as ConditionalTarget } : branch,
      ),
    }));
  }

  // Set or clear (null) the otherwise target of a rule.
  setConditionalOtherwise(ruleId: string, target: unknown): boolean {
    const rule = this.conditionalRule(ruleId);
    if (!rule) return false;
    return this.mutateConditionalRule(ruleId, (current) => ({
      ...current,
      otherwise: (target === undefined ? null : target) as ConditionalTarget | null,
    }));
  }

  private conditionalRule(ruleId: string): ConditionalOrderRule | null {
    const current = this.conditional;
    if (!current) {
      this.fail(['No conditional rules on this route.']);
      return null;
    }
    const rule = current.rules.find((candidate) => candidate.id === ruleId);
    if (!rule) {
      this.fail([`Unknown conditional rule: ${describe(ruleId)}.`]);
      return null;
    }
    return rule;
  }

  private mutateConditionalRule(
    ruleId: string,
    update: (rule: ConditionalOrderRule) => ConditionalOrderRule,
  ): boolean {
    const current = this.conditional;
    if (!current) {
      this.fail(['No conditional rules on this route.']);
      return false;
    }
    const index = current.rules.findIndex((rule) => rule.id === ruleId);
    if (index === -1) {
      this.fail([`Unknown conditional rule: ${describe(ruleId)}.`]);
      return false;
    }
    const rules = current.rules.map((rule, at) => (at === index ? update(rule) : rule));
    return this.commitConditional(rules);
  }

  private commitConditional(rules: readonly ConditionalOrderRule[]): boolean {
    const plan = this.plan;
    if (!plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    const previous = copyConditionalProgram(this.conditional);
    let next: ConditionalOrderProgram | null = null;
    if (rules.length > 0) {
      const parsed = readSavedConditionalProgram({
        version: 1,
        orderCount: plan.orders.length,
        rules,
      });
      if (!parsed.ok) {
        this.fail(parsed.errors);
        return false;
      }
      next = parsed.program.rules.length === 0 ? null : parsed.program;
    }
    const request: OrderConditionalRequest = {
      routeId: plan.id,
      program: next ? copyConditionalProgram(next) : null,
      previous,
      plan: clonePlan(plan),
    };
    return this.dispatch(
      this.actions.onUpdateConditional,
      request,
      'No conditional update action is connected.',
      'Update conditional orders failed.',
      plan,
      next,
    );
  }

  private defaultConditionForField(field: ConditionField): Record<string, unknown> {
    switch (field) {
      case 'cargo':
        return { field: 'cargo', cargoId: this.cargoOptions[0]?.id ?? 'grain', op: 'has' };
      case 'cash':
        return { field: 'cash', op: 'atLeast', value: 0 };
      case 'loadLevel':
        return { field: 'loadLevel', op: 'atLeast', value: 50 };
      case 'stopState':
        return { field: 'stopState', state: 'open' };
      case 'age':
        return { field: 'age', op: 'atLeast', value: 0 };
      case 'condition':
        return { field: 'condition', op: 'atMost', value: 0.5 };
      case 'reliability':
        return { field: 'reliability', op: 'atMost', value: 0.5 };
      case 'needsService':
        return { field: 'needsService', value: true };
    }
  }

  private conditionAt(
    ruleId: string,
    branchIndex: number,
    conditionIndex: number,
  ): OrderCondition | null {
    const rule = this.conditional?.rules.find((candidate) => candidate.id === ruleId);
    const branch = rule?.branches[branchIndex];
    return branch?.when[conditionIndex] ?? null;
  }

  // --- Edits ---

  // Add the chosen stop as a new stop call, appended at the end unless index is given.
  addStop(stopId?: number, index?: number): boolean {
    if (!this.plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    if (this.stops.length === 0) {
      this.fail(['No stops available to add.']);
      return false;
    }
    const chosenId = stopId ?? this.selectedStopId ?? this.stops[0].id;
    const stop = this.stops.find((option) => option.id === chosenId);
    if (!stop) {
      this.fail([`Unknown stop: ${describe(chosenId)}.`]);
      return false;
    }
    const at = index === undefined ? this.plan.orders.length : index;
    const plan = this.plan;
    const allocate = this.allocateOrderId ?? (() => nextOrderId(plan));
    let result;
    try {
      result = addPlanOrder(
        plan,
        {
          stopId: stop.id,
          tile: { x: stop.tile.x, y: stop.tile.y },
          load: this.defaultRule,
        },
        index,
        allocate,
      );
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return false;
    }
    if (!result.ok) {
      this.fail(result.errors);
      return false;
    }
    const added = result.plan.orders[at];
    if (!added) {
      this.fail(['Add order failed.']);
      return false;
    }
    const request: OrderAddRequest = {
      routeId: this.plan.id,
      index: at,
      order: copyRouteOrder(added),
      plan: result.plan,
    };
    const nextConditional = reconcileRouteConditionalOrders(
      this.conditional,
      this.plan.orders,
      result.plan.orders,
    );
    return this.dispatch(
      this.actions.onAddOrder,
      request,
      'No add action is connected.',
      'Add order failed.',
      result.plan,
      nextConditional,
    );
  }

  // Add a Go To depot order for the chosen depot, appended at the end unless index is given.
  // Depot orders carry no load rule: load is 'noLoad', waitTicks 0 and cargoId null.
  addDepot(depotId?: number, index?: number): boolean {
    if (!this.plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    if (this.depots.length === 0) {
      this.fail(['No depot targets available to add.']);
      return false;
    }
    const chosenId = depotId ?? this.selectedDepotId ?? this.depots[0].id;
    const depot = this.depots.find((option) => option.id === chosenId);
    if (!depot) {
      this.fail([`Unknown depot: ${describe(chosenId)}.`]);
      return false;
    }
    const at = index === undefined ? this.plan.orders.length : index;
    const plan = this.plan;
    const allocate = this.allocateOrderId ?? (() => nextOrderId(plan));
    let result;
    try {
      result = addPlanOrder(
        plan,
        {
          stopId: depot.id,
          tile: { x: depot.tile.x, y: depot.tile.y },
          target: 'depot',
          load: 'noLoad',
        },
        index,
        allocate,
      );
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return false;
    }
    if (!result.ok) {
      this.fail(result.errors);
      return false;
    }
    const added = result.plan.orders[at];
    if (!added) {
      this.fail(['Add depot order failed.']);
      return false;
    }
    const request: OrderAddRequest = {
      routeId: this.plan.id,
      index: at,
      order: copyRouteOrder(added),
      plan: result.plan,
    };
    const nextConditional = reconcileRouteConditionalOrders(
      this.conditional,
      this.plan.orders,
      result.plan.orders,
    );
    return this.dispatch(
      this.actions.onAddOrder,
      request,
      'No add action is connected.',
      'Add depot order failed.',
      result.plan,
      nextConditional,
    );
  }

  removeOrder(index: number): boolean {
    if (!this.plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    const result = removePlanOrder(this.plan, index);
    if (!result.ok) {
      this.fail(result.errors);
      return false;
    }
    const removed = this.plan.orders[index];
    const request: OrderRemoveRequest = {
      routeId: this.plan.id,
      index,
      order: copyRouteOrder(removed),
      plan: result.plan,
    };
    const nextConditional = reconcileRouteConditionalOrders(
      this.conditional,
      this.plan.orders,
      result.plan.orders,
    );
    return this.dispatch(
      this.actions.onRemoveOrder,
      request,
      'No remove action is connected.',
      'Remove order failed.',
      result.plan,
      nextConditional,
    );
  }

  moveOrder(fromIndex: number, toIndex: number): boolean {
    if (!this.plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    const result = movePlanOrder(this.plan, fromIndex, toIndex);
    if (!result.ok) {
      this.fail(result.errors);
      return false;
    }
    const moved = this.plan.orders[fromIndex];
    const request: OrderMoveRequest = {
      routeId: this.plan.id,
      fromIndex,
      toIndex,
      orderId: moved.id,
      plan: result.plan,
    };
    const nextConditional = reconcileRouteConditionalOrders(
      this.conditional,
      this.plan.orders,
      result.plan.orders,
    );
    return this.dispatch(
      this.actions.onMoveOrder,
      request,
      'No move action is connected.',
      'Move order failed.',
      result.plan,
      nextConditional,
    );
  }

  moveOrderUp(index: number): boolean {
    return this.moveOrder(index, index - 1);
  }

  moveOrderDown(index: number): boolean {
    return this.moveOrder(index, index + 1);
  }

  // Pick another load rule for the order at index. Wait ticks, cargo filter and rule
  // descriptions follow FLT-004 defaults.
  setRule(index: number, load: unknown): boolean {
    return this.editRule(index, { load }, { load });
  }

  // Set wait ticks for a wait order. Invalid values show validation errors.
  setWaitTicks(index: number, waitTicks: unknown): boolean {
    return this.editRule(index, { waitTicks }, { waitTicks });
  }

  // Set the cargo filter for a load or transfer order. null or an empty string means any cargo.
  setCargoFilter(index: number, cargoId: unknown): boolean {
    const raw = typeof cargoId === 'string' ? cargoId.trim() : cargoId;
    const value = raw === '' ? null : raw;
    return this.editRule(index, { cargoId: value }, { cargoId: value });
  }

  private editRule(
    index: number,
    patch: Record<string, unknown>,
    publicPatch: OrderEditorRulePatch,
  ): boolean {
    const plan = this.plan;
    if (!plan) {
      this.fail(['Order editor has no route.']);
      return false;
    }
    if (!Number.isInteger(index) || index < 0 || index >= plan.orders.length) {
      this.fail([`Order index ${describe(index)} is out of range.`]);
      return false;
    }
    const order = plan.orders[index];
    if (order.target === 'depot') {
      this.fail(['Depot orders cannot be combined with load rules.']);
      return false;
    }
    const ruleResult = updateOrderRule(order, patch);
    if (!ruleResult.ok) {
      this.fail(ruleResult.errors);
      return false;
    }
    const rule = ruleResult.rule;
    const planResult = updatePlanOrder(plan, index, {
      load: rule.load,
      waitTicks: rule.waitTicks,
      cargoId: rule.cargoId,
    });
    if (!planResult.ok) {
      this.fail(planResult.errors);
      return false;
    }
    const updated = planResult.plan.orders[index];
    const request: OrderUpdateRequest = {
      routeId: plan.id,
      index,
      orderId: updated.id,
      patch: { ...publicPatch },
      rule: { ...rule },
      order: copyRouteOrder(updated),
      plan: planResult.plan,
    };
    return this.dispatch(
      this.actions.onUpdateOrder,
      request,
      'No update action is connected.',
      'Update order failed.',
      planResult.plan,
    );
  }

  // --- Internal helpers ---

  private dispatch<T>(
    callback: ((request: T) => OrderEditorOutcome) | undefined,
    request: T,
    missing: string,
    fallback: string,
    nextPlan: RoutePlan,
    nextConditional?: ConditionalOrderProgram | null,
  ): boolean {
    if (typeof callback !== 'function') {
      this.fail([missing]);
      return false;
    }
    let outcome: OrderEditorOutcome;
    try {
      outcome = callback(request);
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return false;
    }
    if (outcome && outcome.ok === false) {
      this.fail([
        typeof outcome.error === 'string' && outcome.error.trim() !== '' ? outcome.error : fallback,
      ]);
      return false;
    }
    this.plan = nextPlan;
    if (nextConditional !== undefined) this.conditional = copyConditionalProgram(nextConditional);
    this.message = null;
    this.render();
    return true;
  }

  private fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Order edit failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }

  private readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    const button =
      target && typeof target.closest === 'function'
        ? target.closest<HTMLButtonElement>('button[data-action]')
        : null;
    if (!button || button.disabled) return;
    const action = button.dataset.action;
    if (action === 'add') {
      this.addStop();
      return;
    }
    if (action === 'add-depot') {
      this.addDepot();
      return;
    }
    if (action === 'conditional-add-rule') {
      const select = this.findRoleElement('conditionalNewOrder') as
        | (HTMLElement & { value?: unknown })
        | null;
      const raw = select && typeof select.value === 'string' ? select.value : '';
      const orderIndex = raw.trim() === '' ? undefined : Number(raw);
      this.addConditionalRule(
        typeof orderIndex === 'number' && Number.isInteger(orderIndex) ? orderIndex : undefined,
      );
      return;
    }
    const ruleId = button.dataset.ruleId;
    if (ruleId) {
      const branchIndex = Number(button.dataset.branchIndex);
      const conditionIndex = Number(button.dataset.conditionIndex);
      if (action === 'conditional-remove-rule') {
        this.removeConditionalRule(ruleId);
        return;
      }
      if (action === 'conditional-add-branch') {
        this.addConditionalBranch(ruleId);
        return;
      }
      if (action === 'conditional-remove-branch') {
        this.removeConditionalBranch(ruleId, branchIndex);
        return;
      }
      if (action === 'conditional-add-condition') {
        this.addConditionalCondition(ruleId, branchIndex);
        return;
      }
      if (action === 'conditional-remove-condition') {
        this.removeConditionalCondition(ruleId, branchIndex, conditionIndex);
        return;
      }
    }
    const index = Number(button.dataset.index);
    if (action === 'move-up') this.moveOrderUp(index);
    else if (action === 'move-down') this.moveOrderDown(index);
    else if (action === 'remove') this.removeOrder(index);
  };

  private readonly onChange = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    const role = target.dataset.role;
    const value = typeof target.value === 'string' ? target.value : '';
    if (role === 'stop') {
      const id = Number(value);
      if (Number.isInteger(id) && id > 0) this.selectedStopId = id;
      return;
    }
    if (role === 'depot') {
      const id = Number(value);
      if (Number.isInteger(id) && id > 0) this.selectedDepotId = id;
      return;
    }
    if (role === 'conditionalNewOrder') return;
    if (typeof role === 'string' && role.startsWith('conditional')) {
      const ruleId = target.dataset.ruleId;
      if (!ruleId) return;
      const branchIndex = Number(target.dataset.branchIndex);
      const conditionIndex = Number(target.dataset.conditionIndex);
      if (role === 'conditionalField') {
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, { field: value });
      } else if (role === 'conditionalOp') {
        const current = this.conditionAt(ruleId, branchIndex, conditionIndex);
        const patch: Record<string, unknown> = { op: value };
        if (current && current.field === 'cargo') {
          if (value === 'has' || value === 'notHas') patch.value = undefined;
          else if (current.value === undefined) patch.value = 0;
        }
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, patch);
      } else if (role === 'conditionalValue') {
        const trimmed = value.trim();
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, {
          value: trimmed === '' ? Number.NaN : Number(trimmed),
        });
      } else if (role === 'conditionalCargo') {
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, { cargoId: value });
      } else if (role === 'conditionalBool') {
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, {
          value: value === 'true',
        });
      } else if (role === 'conditionalState') {
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, { state: value });
      } else if (role === 'conditionalNegate') {
        this.updateConditionalCondition(ruleId, branchIndex, conditionIndex, {
          negate: value === 'true',
        });
      } else if (role === 'conditionalTarget') {
        const parsed = parseConditionalTargetValue(value);
        if (parsed !== null) this.setConditionalTarget(ruleId, branchIndex, parsed);
      } else if (role === 'conditionalOtherwise') {
        this.setConditionalOtherwise(ruleId, parseConditionalTargetValue(value));
      }
      return;
    }
    const index = Number(target.dataset.index);
    if (role === 'rule') {
      this.setRule(index, value);
    } else if (role === 'waitTicks') {
      this.setWaitTicks(index, value.trim() === '' ? Number.NaN : Number(value));
    } else if (role === 'cargoFilter') {
      this.setCargoFilter(index, value === '' ? null : value);
    }
  };

  // Find a control by data-role in the mounted root. Works with DOM querySelector and the
  // lightweight fake roots used in tests.
  private findRoleElement(role: string): HTMLElement | null {
    const root = this.root as
      | (HTMLElement & { querySelector?: (selector: string) => Element | null })
      | null;
    if (!root) return null;
    if (typeof root.querySelector === 'function') {
      return root.querySelector(`[data-role="${role}"]`) as HTMLElement | null;
    }
    const queue: HTMLElement[] = [];
    const children = (root as unknown as { children?: ArrayLike<HTMLElement> }).children;
    if (children) for (let i = 0; i < children.length; i++) queue.push(children[i]);
    while (queue.length > 0) {
      const node = queue.shift() as HTMLElement;
      if (node.dataset && node.dataset.role === role) return node;
      const nodeChildren = (node as unknown as { children?: ArrayLike<HTMLElement> }).children;
      if (nodeChildren) for (let i = 0; i < nodeChildren.length; i++) queue.push(nodeChildren[i]);
    }
    return null;
  }

  // --- Rendering ---

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    if (!this.plan) {
      this.view = null;
      return;
    }
    const view = buildOrderEditorView({
      route: this.plan,
      stops: this.stops,
      depots: this.depots,
      cargoOptions: this.cargoOptions,
      includeTransfer: this.includeTransfer,
      conditionalOrders: this.conditional,
    });
    this.view = view;

    const panel = el('div', 'order-editor');
    panel.dataset.routeId = String(view.routeId);
    panel.dataset.valid = String(view.valid);

    const head = el('div', 'order-editor-head');
    const title = el('h3', 'order-editor-title');
    title.textContent = `Orders — ${view.routeName}`;
    const count = el('span', 'order-editor-count');
    count.textContent = `${view.count} ${view.count === 1 ? 'stop' : 'stops'}`;
    head.append(title, count);
    panel.append(head);

    if (this.message) {
      const message = el('p', `order-editor-message ${this.message.kind}`);
      message.dataset.kind = this.message.kind;
      message.textContent = this.message.text;
      panel.append(message);
    }

    if (view.errors.length > 0) {
      const list = el('ul', 'order-editor-plan-errors');
      for (const error of view.errors) {
        const item = el('li', 'order-editor-error');
        item.textContent = error;
        list.append(item);
      }
      panel.append(list);
    }

    const orders = el('ol', 'order-editor-orders');
    for (const order of view.orders) orders.append(this.renderOrder(view, order));
    panel.append(orders);

    if (view.count === 0) {
      const empty = el('p', 'order-editor-empty');
      empty.textContent = 'No stops yet. Add a stop to start this route.';
      panel.append(empty);
    }

    panel.append(this.renderConditional(view));
    panel.append(this.renderAdd(view));
    root.append(panel);
  }

  // FLT-034 Conditional section: one rule card per order with branch rows and an otherwise
  // row. The section adds, edits and deletes rules, branches and conditions.
  private renderConditional(view: OrderEditorView): HTMLElement {
    const section = el('section', 'order-editor-conditional');
    const title = el('h4', 'order-editor-conditional-title');
    title.textContent = 'Conditional orders';
    section.append(title);
    const conditional = view.conditional;
    if (conditional.orderOptions.length === 0) {
      const empty = el('p', 'order-editor-conditional-empty');
      empty.textContent = 'Add stops before adding conditional rules.';
      section.append(empty);
      return section;
    }

    const add = el('div', 'order-editor-conditional-add');
    const orderSelect = el('select', 'order-editor-conditional-new-order');
    orderSelect.dataset.role = 'conditionalNewOrder';
    orderSelect.title = 'Order for the new conditional rule';
    for (const option of conditional.orderOptions) {
      const node = el('option', '');
      node.value = String(option.index);
      node.textContent = option.label;
      orderSelect.append(node);
    }
    const usedOrders = new Set(conditional.rules.map((rule) => rule.orderIndex));
    const free = conditional.orderOptions.find((option) => !usedOrders.has(option.index));
    orderSelect.value = String((free ?? conditional.orderOptions[0]).index);
    const addButton = el('button', 'order-editor-conditional-add-rule');
    addButton.type = 'button';
    addButton.dataset.action = 'conditional-add-rule';
    addButton.textContent = 'Add rule';
    addButton.title = 'Add a conditional rule to the chosen order';
    add.append(orderSelect, addButton);
    section.append(add);

    if (conditional.rules.length === 0) {
      const none = el('p', 'order-editor-conditional-none');
      none.textContent = 'No conditional rules.';
      section.append(none);
    }

    const list = el('div', 'order-editor-conditional-rules');
    for (const rule of conditional.rules) list.append(this.renderConditionalRule(view, rule));
    section.append(list);
    return section;
  }

  private renderConditionalRule(
    view: OrderEditorView,
    rule: OrderEditorView['conditional']['rules'][number],
  ): HTMLElement {
    const ruleEl = el('div', 'order-editor-conditional-rule');
    ruleEl.dataset.ruleId = rule.ruleId;
    ruleEl.dataset.orderIndex = String(rule.orderIndex);

    const head = el('div', 'order-editor-conditional-rule-head');
    const label = el('span', 'order-editor-conditional-rule-order');
    label.textContent = rule.orderLabel;
    const removeRule = el('button', 'order-editor-conditional-remove-rule');
    removeRule.type = 'button';
    removeRule.dataset.action = 'conditional-remove-rule';
    removeRule.dataset.ruleId = rule.ruleId;
    removeRule.textContent = 'Delete rule';
    removeRule.title = 'Delete this conditional rule';
    head.append(label, removeRule);
    ruleEl.append(head);

    for (const branch of rule.branches) {
      const branchEl = el('div', 'order-editor-conditional-branch');
      branchEl.dataset.ruleId = rule.ruleId;
      branchEl.dataset.branchIndex = String(branch.branchIndex);
      const conditions = el('div', 'order-editor-conditional-conditions');
      branch.conditions.forEach((condition, conditionIndex) => {
        conditions.append(
          this.renderConditionalCondition(view, rule.ruleId, branch.branchIndex, conditionIndex, condition),
        );
      });
      branchEl.append(conditions);

      const summary = el('span', 'order-editor-conditional-branch-summary');
      summary.textContent = branch.label;
      branchEl.append(summary);

      const actions = el('div', 'order-editor-conditional-branch-actions');
      const addCondition = el('button', 'order-editor-conditional-add-condition');
      addCondition.type = 'button';
      addCondition.dataset.action = 'conditional-add-condition';
      addCondition.dataset.ruleId = rule.ruleId;
      addCondition.dataset.branchIndex = String(branch.branchIndex);
      addCondition.textContent = 'Add condition';
      addCondition.title = 'Add an AND condition to this branch';

      const targetLabel = el('label', 'order-editor-conditional-target-field');
      const targetText = el('span', 'order-editor-conditional-target-label');
      targetText.textContent = 'Then';
      const targetSelect = this.buildConditionalTargetSelect(
        view,
        'conditionalTarget',
        rule.ruleId,
        String(branch.branchIndex),
        branch.target,
        false,
      );
      targetLabel.append(targetText, targetSelect);

      const removeBranch = el('button', 'order-editor-conditional-remove-branch');
      removeBranch.type = 'button';
      removeBranch.dataset.action = 'conditional-remove-branch';
      removeBranch.dataset.ruleId = rule.ruleId;
      removeBranch.dataset.branchIndex = String(branch.branchIndex);
      removeBranch.textContent = 'Delete branch';
      removeBranch.title = 'Delete this branch';

      actions.append(addCondition, targetLabel, removeBranch);
      branchEl.append(actions);
      ruleEl.append(branchEl);
    }

    const addBranch = el('button', 'order-editor-conditional-add-branch');
    addBranch.type = 'button';
    addBranch.dataset.action = 'conditional-add-branch';
    addBranch.dataset.ruleId = rule.ruleId;
    addBranch.textContent = 'Add branch';
    addBranch.title = 'Add another branch to this rule';
    ruleEl.append(addBranch);

    const otherwise = el('div', 'order-editor-conditional-otherwise');
    const otherwiseLabel = el('span', 'order-editor-conditional-otherwise-label');
    otherwiseLabel.textContent = 'Otherwise';
    const otherwiseSelect = this.buildConditionalTargetSelect(
      view,
      'conditionalOtherwise',
      rule.ruleId,
      null,
      rule.otherwise,
      true,
    );
    const otherwiseText = el('span', 'order-editor-conditional-otherwise-summary');
    otherwiseText.textContent = rule.otherwiseText;
    otherwise.append(otherwiseLabel, otherwiseSelect, otherwiseText);
    ruleEl.append(otherwise);
    return ruleEl;
  }

  private renderConditionalCondition(
    view: OrderEditorView,
    ruleId: string,
    branchIndex: number,
    conditionIndex: number,
    condition: OrderCondition,
  ): HTMLElement {
    const row = el('div', 'order-editor-conditional-condition');
    row.dataset.ruleId = ruleId;
    row.dataset.branchIndex = String(branchIndex);
    row.dataset.conditionIndex = String(conditionIndex);
    const bind = (node: HTMLElement, role: string): void => {
      node.dataset.role = role;
      node.dataset.ruleId = ruleId;
      node.dataset.branchIndex = String(branchIndex);
      node.dataset.conditionIndex = String(conditionIndex);
    };
    const makeSelect = (
      role: string,
      options: readonly OrderEditorConditionalOption[],
      value: string,
      title: string,
    ): HTMLSelectElement => {
      const select = el('select', 'order-editor-conditional-control');
      bind(select, role);
      select.title = title;
      for (const option of options) {
        const node = el('option', '');
        node.value = option.value;
        node.textContent = option.label;
        select.append(node);
      }
      select.value = value;
      return select;
    };
    const makeNumber = (
      value: number,
      min: string,
      max: string | null,
      step: string,
    ): HTMLInputElement => {
      const input = el('input', 'order-editor-conditional-value');
      input.type = 'number';
      input.min = min;
      if (max !== null) input.max = max;
      input.step = step;
      input.value = String(value);
      bind(input, 'conditionalValue');
      input.title = 'Condition value';
      return input;
    };

    row.append(
      makeSelect('conditionalField', view.conditional.fields, condition.field, 'Condition field'),
    );

    switch (condition.field) {
      case 'cargo': {
        const cargoOptions: OrderEditorConditionalOption[] = view.cargoOptions.map((cargo) => ({
          value: cargo.id,
          label: cargo.name,
        }));
        if (!cargoOptions.some((option) => option.value === condition.cargoId)) {
          cargoOptions.push({ value: condition.cargoId, label: condition.cargoId });
        }
        row.append(
          makeSelect('conditionalOp', view.conditional.cargoOps, condition.op, 'Cargo operator'),
          makeSelect('conditionalCargo', cargoOptions, condition.cargoId, 'Cargo'),
        );
        if (condition.op === 'atLeast' || condition.op === 'atMost') {
          row.append(makeNumber(condition.value ?? 0, '0', null, '1'));
        }
        break;
      }
      case 'cash':
        row.append(
          makeSelect('conditionalOp', view.conditional.numericOps, condition.op, 'Comparison'),
          makeNumber(condition.value, '0', null, '1'),
        );
        break;
      case 'loadLevel':
        row.append(
          makeSelect('conditionalOp', view.conditional.numericOps, condition.op, 'Comparison'),
          makeNumber(condition.value, '0', '100', '1'),
        );
        break;
      case 'age':
        row.append(
          makeSelect('conditionalOp', view.conditional.numericOps, condition.op, 'Comparison'),
          makeNumber(condition.value, '0', null, '1'),
        );
        break;
      case 'condition':
        row.append(
          makeSelect('conditionalOp', view.conditional.numericOps, condition.op, 'Comparison'),
          makeNumber(condition.value, '0', '1', '0.05'),
        );
        break;
      case 'reliability':
        row.append(
          makeSelect('conditionalOp', view.conditional.numericOps, condition.op, 'Comparison'),
          makeNumber(condition.value, '0', '1', '0.05'),
        );
        break;
      case 'stopState':
        row.append(
          makeSelect('conditionalState', view.conditional.stopStates, condition.state, 'Stop state'),
          makeSelect(
            'conditionalNegate',
            [
              { value: 'false', label: 'is' },
              { value: 'true', label: 'is not' },
            ],
            condition.negate === true ? 'true' : 'false',
            'State match',
          ),
        );
        break;
      case 'needsService':
        row.append(
          makeSelect(
            'conditionalBool',
            [
              { value: 'true', label: 'yes' },
              { value: 'false', label: 'no' },
            ],
            condition.value ? 'true' : 'false',
            'Needs service',
          ),
        );
        break;
    }

    const text = el('span', 'order-editor-conditional-condition-text');
    text.textContent = formatCondition(condition);
    const removeCondition = el('button', 'order-editor-conditional-remove-condition');
    removeCondition.type = 'button';
    removeCondition.dataset.action = 'conditional-remove-condition';
    removeCondition.dataset.ruleId = ruleId;
    removeCondition.dataset.branchIndex = String(branchIndex);
    removeCondition.dataset.conditionIndex = String(conditionIndex);
    removeCondition.textContent = 'Remove condition';
    removeCondition.title = 'Remove this condition';
    row.append(text, removeCondition);
    return row;
  }

  // Target picker for a branch (allowNull false) or a rule's otherwise target (allowNull true).
  private buildConditionalTargetSelect(
    view: OrderEditorView,
    role: string,
    ruleId: string,
    branchIndex: string | null,
    selected: ConditionalTarget | null,
    allowNull: boolean,
  ): HTMLSelectElement {
    const select = el('select', 'order-editor-conditional-target');
    select.dataset.role = role;
    select.dataset.ruleId = ruleId;
    if (branchIndex !== null) select.dataset.branchIndex = branchIndex;
    const add = (value: string, text: string): void => {
      const node = el('option', '');
      node.value = value;
      node.textContent = text;
      select.append(node);
    };
    if (allowNull) {
      if (selected === 'next') add('next', 'Next order');
      else add('', 'Next order (default)');
    } else {
      add('next', 'Next order');
    }
    add('end', 'End of route');
    for (const option of view.conditional.orderOptions) {
      add(String(option.index), option.label);
    }
    select.value = selected === null ? '' : String(selected);
    return select;
  }

  private renderOrder(view: OrderEditorView, order: OrderEditorOrderView): HTMLElement {
    const row = el('li', `order-editor-order${order.valid ? '' : ' invalid'}`);
    row.dataset.index = String(order.index);
    row.dataset.orderId = String(order.orderId);
    row.dataset.rule = order.load;
    row.dataset.target = order.target;

    const head = el('div', 'order-editor-order-head');
    const num = el('span', 'order-editor-order-num');
    num.textContent = `${order.index + 1}.`;
    const stop = el('span', 'order-editor-order-stop');
    stop.textContent = order.stopName;
    const summary = el('span', 'order-editor-order-summary');
    summary.textContent = order.summary;
    head.append(num, stop, summary);
    row.append(head);

    const description = el('p', 'order-editor-order-desc');
    description.textContent = order.description;
    row.append(description);

    if (order.status !== 'active') {
      const status = el('p', `order-editor-order-status ${order.status}`);
      status.textContent = order.isDepot
        ? order.status === 'ghost'
          ? 'Ghost depot'
          : 'Invalid depot'
        : order.status === 'ghost'
          ? 'Ghost stop'
          : 'Invalid stop';
      row.append(status);
    }

    const fields = el('div', 'order-editor-fields');

    if (!order.isDepot) {
      const ruleField = el('label', 'order-editor-field order-editor-rule-field');
      const ruleLabel = el('span', 'order-editor-field-label');
      ruleLabel.textContent = 'Rule';
      const ruleSelect = el('select', 'order-editor-rule');
      ruleSelect.dataset.role = 'rule';
      ruleSelect.dataset.index = String(order.index);
      ruleSelect.title = order.description;
      for (const option of view.ruleOptions) {
        const node = el('option', '');
        node.value = option.rule;
        node.textContent = option.label;
        ruleSelect.append(node);
      }
      ruleSelect.value = order.load;
      ruleField.append(ruleLabel, ruleSelect);
      fields.append(ruleField);

      if (order.usesWaitTicks) {
        const waitField = el('label', 'order-editor-field order-editor-wait-field');
        const waitLabel = el('span', 'order-editor-field-label');
        waitLabel.textContent = 'Wait ticks';
        const waitInput = el('input', 'order-editor-wait-ticks');
        waitInput.type = 'number';
        waitInput.min = '1';
        waitInput.step = '1';
        waitInput.value = String(order.waitTicks);
        waitInput.dataset.role = 'waitTicks';
        waitInput.dataset.index = String(order.index);
        waitInput.title = 'Ticks to stay at this stop.';
        waitField.append(waitLabel, waitInput);
        fields.append(waitField);
      }

      if (order.allowsCargoFilter) {
        const cargoField = el('label', 'order-editor-field order-editor-cargo-field');
        const cargoLabel = el('span', 'order-editor-field-label');
        cargoLabel.textContent = 'Cargo';
        const cargoSelect = el('select', 'order-editor-cargo');
        cargoSelect.dataset.role = 'cargoFilter';
        cargoSelect.dataset.index = String(order.index);
        const any = el('option', '');
        any.value = '';
        any.textContent = 'Any compatible cargo';
        cargoSelect.append(any);
        let known = false;
        for (const cargo of view.cargoOptions) {
          const node = el('option', '');
          node.value = cargo.id;
          node.textContent = cargo.name;
          cargoSelect.append(node);
          if (cargo.id === order.cargoId) known = true;
        }
        // Keep a saved cargo id visible even when it is not in the option list.
        if (order.cargoId !== null && !known) {
          const extra = el('option', '');
          extra.value = order.cargoId;
          extra.textContent = order.cargoId;
          cargoSelect.append(extra);
        }
        cargoSelect.value = order.cargoId ?? '';
        cargoField.append(cargoLabel, cargoSelect);
        fields.append(cargoField);
      }
    }
    row.append(fields);

    if (order.errors.length > 0) {
      const list = el('ul', 'order-editor-order-errors');
      for (const error of order.errors) {
        const item = el('li', 'order-editor-error');
        item.textContent = error;
        list.append(item);
      }
      row.append(list);
    }

    const actions = el('div', 'order-editor-order-actions');
    const up = el('button', 'order-editor-move-up');
    up.type = 'button';
    up.dataset.action = 'move-up';
    up.dataset.index = String(order.index);
    up.textContent = 'Move up';
    up.title = 'Move this stop up';
    up.disabled = order.isFirst;

    const down = el('button', 'order-editor-move-down');
    down.type = 'button';
    down.dataset.action = 'move-down';
    down.dataset.index = String(order.index);
    down.textContent = 'Move down';
    down.title = 'Move this stop down';
    down.disabled = order.isLast;

    const remove = el('button', 'order-editor-remove');
    remove.type = 'button';
    remove.dataset.action = 'remove';
    remove.dataset.index = String(order.index);
    remove.textContent = 'Remove stop';
    remove.title = 'Remove this stop';

    actions.append(up, down, remove);
    row.append(actions);
    return row;
  }

  private renderAdd(view: OrderEditorView): HTMLElement {
    const add = el('div', 'order-editor-add');

    const stopSelect = el('select', 'order-editor-stop-picker');
    stopSelect.dataset.role = 'stop';
    stopSelect.title = 'Stop to add';
    stopSelect.disabled = view.stops.length === 0;
    for (const stop of view.stops) {
      const node = el('option', '');
      node.value = String(stop.id);
      node.textContent = stop.name;
      stopSelect.append(node);
    }
    const selected =
      this.selectedStopId !== null && view.stops.some((stop) => stop.id === this.selectedStopId)
        ? this.selectedStopId
        : view.stops.length > 0
          ? view.stops[0].id
          : null;
    stopSelect.value = selected === null ? '' : String(selected);

    const button = el('button', 'order-editor-add-stop');
    button.type = 'button';
    button.dataset.action = 'add';
    button.textContent = 'Add stop';
    button.title = 'Add the chosen stop to the end of the route';
    button.disabled = !view.canAdd;

    add.append(stopSelect, button);
    if (!view.canAdd) {
      const hint = el('p', 'order-editor-add-hint');
      hint.textContent = 'No stops available to add.';
      add.append(hint);
    }

    // Depot targets: add a Go To depot order that drives to the depot and parks.
    if (view.depots.length > 0) {
      const depotSelect = el('select', 'order-editor-depot-picker');
      depotSelect.dataset.role = 'depot';
      depotSelect.title = 'Depot target';
      depotSelect.disabled = view.depots.length === 0;
      for (const depot of view.depots) {
        const node = el('option', '');
        node.value = String(depot.id);
        node.textContent = depot.name;
        depotSelect.append(node);
      }
      const selectedDepot =
        this.selectedDepotId !== null && view.depots.some((depot) => depot.id === this.selectedDepotId)
          ? this.selectedDepotId
          : view.depots.length > 0
            ? view.depots[0].id
            : null;
      depotSelect.value = selectedDepot === null ? '' : String(selectedDepot);

      const depotButton = el('button', 'order-editor-add-depot');
      depotButton.type = 'button';
      depotButton.dataset.action = 'add-depot';
      depotButton.textContent = 'Add depot target';
      depotButton.title = 'Add a Go To depot order';
      depotButton.disabled = !view.canAddDepot;
      add.append(depotSelect, depotButton);
    }
    return add;
  }
}

export function createOrderEditorPanel(actions: OrderEditorActions = {}): OrderEditorPanel {
  return new OrderEditorPanel(actions);
}
