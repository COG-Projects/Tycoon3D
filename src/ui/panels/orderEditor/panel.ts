import { el } from './dom';
import { renderConditional } from './conditionalRender';
import { OrderEditingPanel } from './orderActions';
import type {
  OrderEditorActions,
  OrderEditorOrderView,
  OrderEditorView,
} from './types';
import { buildOrderEditorView, parseConditionalTargetValue } from './view';

// UI-003 order editor DOM panel: events, rendering and factory.

export class OrderEditorPanel extends OrderEditingPanel {
  protected readonly onClick = (event: Event): void => {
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

  protected readonly onChange = (event: Event): void => {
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

  protected render(): void {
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

    panel.append(renderConditional(view));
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
