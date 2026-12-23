import { updateOrderRule } from '../../../sim/fleet/orders';
import {
  addPlanOrder,
  copyRouteOrder,
  movePlanOrder,
  reconcileRouteConditionalOrders,
  removePlanOrder,
  updatePlanOrder,
} from '../../../sim/routes/plans';
import type {
  OrderAddRequest,
  OrderEditorRulePatch,
  OrderMoveRequest,
  OrderRemoveRequest,
  OrderUpdateRequest,
} from './types';
import { ConditionalOrderEditorPanel } from './conditionalActions';
import { describe, nextOrderId } from './view';

// Order add, remove, move and load-rule edits for the UI-003 order editor panel.

export abstract class OrderEditingPanel extends ConditionalOrderEditorPanel {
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

  protected editRule(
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
}
