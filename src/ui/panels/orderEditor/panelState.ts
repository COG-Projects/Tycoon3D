import type { ConditionalOrderProgram } from '../../../sim/fleet/conditionalOrders';
import { DEFAULT_ORDER_RULE } from '../../../sim/fleet/orders';
import type { RoutePlan } from '../../../sim/routes/plans';
import { isOrderLoadRule, type OrderLoadRule } from '../../../sim/routes/types';
import type {
  OrderEditorActions,
  OrderEditorCargoOption,
  OrderEditorInput,
  OrderEditorMessage,
  OrderEditorOutcome,
  OrderEditorStopOption,
  OrderEditorView,
} from './types';
import {
  cloneConditionalProgram,
  clonePlan,
  copyCargoOptions,
  copyConditionalProgram,
  copyStops,
  isRecord,
} from './view';

// Shared state, lifecycle and dispatch for the UI-003 order editor panel.

export abstract class OrderEditorPanelBase {
  readonly id = 'orderEditor';

  protected readonly actions: OrderEditorActions;
  protected root: HTMLElement | null = null;
  protected plan: RoutePlan | null = null;
  protected view: OrderEditorView | null = null;
  protected message: OrderEditorMessage | null = null;
  protected stops: OrderEditorStopOption[] = [];
  protected depots: OrderEditorStopOption[] = [];
  protected cargoOptions: OrderEditorCargoOption[] = [];
  protected includeTransfer = false;
  protected defaultRule: OrderLoadRule = DEFAULT_ORDER_RULE;
  protected allocateOrderId: (() => number) | null = null;
  protected selectedStopId: number | null = null;
  protected selectedDepotId: number | null = null;
  protected conditional: ConditionalOrderProgram | null = null;

  protected abstract render(): void;
  protected abstract readonly onClick: (event: Event) => void;
  protected abstract readonly onChange: (event: Event) => void;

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

  protected dispatch<T>(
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

  protected fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Order edit failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }
}
