import { formatCondition, type ConditionalTarget, type OrderCondition } from '../../../sim/fleet/conditionalOrders';
import { el } from './dom';
import type { OrderEditorConditionalOption, OrderEditorView } from './types';

// FLT-034 conditional section rendering, kept pure so the panel class stays small.

// FLT-034 Conditional section: one rule card per order with branch rows and an otherwise
// row. The section adds, edits and deletes rules, branches and conditions.
export function renderConditional(view: OrderEditorView): HTMLElement {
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
  for (const rule of conditional.rules) list.append(renderConditionalRule(view, rule));
  section.append(list);
  return section;
}

function renderConditionalRule(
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
        renderConditionalCondition(view, rule.ruleId, branch.branchIndex, conditionIndex, condition),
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
    const targetSelect = buildConditionalTargetSelect(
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
  const otherwiseSelect = buildConditionalTargetSelect(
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

function renderConditionalCondition(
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
function buildConditionalTargetSelect(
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
