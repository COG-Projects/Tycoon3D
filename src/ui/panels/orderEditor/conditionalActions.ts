import {
  isConditionField,
  readSavedConditionalProgram,
  type ConditionalBranch,
  type ConditionalOrderProgram,
  type ConditionalOrderRule,
  type ConditionalTarget,
  type ConditionField,
  type OrderCondition,
} from '../../../sim/fleet/conditionalOrders';
import type { OrderConditionalRequest } from './types';
import { OrderEditorPanelBase } from './panelState';
import {
  clonePlan,
  copyConditionalProgram,
  describe,
  isRecord,
  nextConditionalRuleId,
} from './view';

// FLT-034 conditional order editing actions for the UI-003 order editor panel.

export abstract class ConditionalOrderEditorPanel extends OrderEditorPanelBase {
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

  protected conditionalRule(ruleId: string): ConditionalOrderRule | null {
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

  protected mutateConditionalRule(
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

  protected commitConditional(rules: readonly ConditionalOrderRule[]): boolean {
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

  protected defaultConditionForField(field: ConditionField): Record<string, unknown> {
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

  protected conditionAt(
    ruleId: string,
    branchIndex: number,
    conditionIndex: number,
  ): OrderCondition | null {
    const rule = this.conditional?.rules.find((candidate) => candidate.id === ruleId);
    const branch = rule?.branches[branchIndex];
    return branch?.when[conditionIndex] ?? null;
  }
}
