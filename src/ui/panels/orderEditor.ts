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
  addPlanOrder,
  copyRouteOrder,
  movePlanOrder,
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

export interface OrderEditorView {
  readonly routeId: number;
  readonly routeName: string;
  readonly transport: TransportKind;
  readonly orders: readonly OrderEditorOrderView[];
  readonly count: number;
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

export interface OrderEditorActions {
  onAddOrder?: (request: OrderAddRequest) => OrderEditorOutcome;
  onRemoveOrder?: (request: OrderRemoveRequest) => OrderEditorOutcome;
  onMoveOrder?: (request: OrderMoveRequest) => OrderEditorOutcome;
  onUpdateOrder?: (request: OrderUpdateRequest) => OrderEditorOutcome;
}

export interface OrderEditorInput {
  readonly route: RoutePlan | Route;
  readonly stops?: readonly OrderEditorStopOption[];
  readonly depots?: readonly OrderEditorStopOption[];
  readonly cargoOptions?: readonly OrderEditorCargoOption[];
  readonly includeTransfer?: boolean;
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
    return this.dispatch(
      this.actions.onAddOrder,
      request,
      'No add action is connected.',
      'Add order failed.',
      result.plan,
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
    return this.dispatch(
      this.actions.onAddOrder,
      request,
      'No add action is connected.',
      'Add depot order failed.',
      result.plan,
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
    return this.dispatch(
      this.actions.onRemoveOrder,
      request,
      'No remove action is connected.',
      'Remove order failed.',
      result.plan,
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
    return this.dispatch(
      this.actions.onMoveOrder,
      request,
      'No move action is connected.',
      'Move order failed.',
      result.plan,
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
    const index = Number(target.dataset.index);
    if (role === 'rule') {
      this.setRule(index, value);
    } else if (role === 'waitTicks') {
      this.setWaitTicks(index, value.trim() === '' ? Number.NaN : Number(value));
    } else if (role === 'cargoFilter') {
      this.setCargoFilter(index, value === '' ? null : value);
    }
  };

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

    panel.append(this.renderAdd(view));
    root.append(panel);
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
