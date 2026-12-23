import type {
  ConditionalEditorRow,
  ConditionalOrderProgram,
  ConditionalTarget,
  OrderCondition,
} from '../../../sim/fleet/conditionalOrders';
import type { OrderRuleOption, SavedOrderRule } from '../../../sim/fleet/orders';
import type { TransportKind } from '../../../sim/fleet/types';
import type { RoutePlan } from '../../../sim/routes/plans';
import type { OrderLoadRule, OrderTargetKind, Route, RouteOrder } from '../../../sim/routes/types';
import type { OrderStatus, TileCoord } from '../../../sim/types';

// Public view and action contracts of the UI-003 order editor panel.

export interface OrderEditorStopOption {
  readonly id: number;
  readonly name: string;
  readonly tile: TileCoord;
}

export interface OrderEditorCargoOption {
  readonly id: string;
  readonly name: string;
}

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
  // Rule choices for the picker. The base rules come first. 'transfer' is added when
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
