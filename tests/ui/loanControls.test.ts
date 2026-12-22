import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { validateGameState } from '../../src/save';
import { applyDifficulty, getDifficulty } from '../../src/sim/economy/difficulty';
import {
  LOAN_RULES,
  accrueDailyInterest,
  getActiveLoans,
  getLoanRulesForState,
  getTotalDebt,
  validateLoans,
} from '../../src/sim/economy/loans';
import { Simulation } from '../../src/sim/simulation';
import {
  buildFinancePanelView,
  createFinancePanel,
  type FinancePanel,
} from '../../src/ui/panels/financePanel';

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  title = '';
  type = '';
  disabled = false;
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  private readonly attributes: Record<string, string> = {};

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = String(value);
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) child.parent = null;
    this.children = [];
    if (nodes.length > 0) this.append(...nodes);
  }
  click(): void {
    if (this.disabled) return;
    for (const listener of [...this.listeners]) {
      if (listener.type === 'click') listener.fn({ type: 'click', target: this });
    }
  }
}

class FakeDocument {
  createElement(tag: string): FakeElement {
    return new FakeElement(tag.toUpperCase());
  }
}

let previousDocument: unknown;

beforeEach(() => {
  previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = new FakeDocument();
});

afterEach(() => {
  (globalThis as { document?: unknown }).document = previousDocument;
});

function fakeEl(tag = 'div'): FakeElement {
  return new FakeDocument().createElement(tag);
}

function walk(node: FakeElement, visit: (el: FakeElement) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function nodes(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const found: FakeElement[] = [];
  walk(root, (el) => {
    if (predicate(el)) found.push(el);
  });
  return found;
}

function allText(root: FakeElement): string {
  let text = root.textContent ?? '';
  for (const child of root.children) text += '\n' + allText(child);
  return text;
}

function byAction(root: FakeElement, action: 'borrow' | 'repay'): FakeElement[] {
  return nodes(root, (el) => el.dataset.action === action);
}

function button(
  root: FakeElement,
  action: 'borrow' | 'repay',
  amount: number,
  loanId?: number,
): FakeElement | undefined {
  return byAction(root, action).find(
    (el) =>
      el.dataset.amount === String(amount) &&
      (loanId === undefined || el.dataset.loanId === String(loanId)),
  );
}

function setupPanel(sim: Simulation): { panel: FinancePanel; root: FakeElement } {
  const panel = createFinancePanel();
  const root = fakeEl();
  panel.mount(root as unknown as HTMLElement);
  panel.update({ state: sim.state });
  return { panel, root };
}

function tickDay(sim: Simulation): void {
  const startDay = sim.state.day;
  for (let i = 0; i < SETTINGS.ticksPerDay; i++) sim.tick();
  expect(sim.state.day).toBe(startDay + 1);
}

describe('ECO-013 finance panel loan controls', () => {
  test('borrow buttons obey the normal loan limits and add cash, debt and a ledger row', () => {
    const sim = Simulation.newGame(41);
    const { panel, root } = setupPanel(sim);
    const view = panel.getView();
    expect(view).not.toBeNull();
    expect(view!.loanRules).toEqual({ ...LOAN_RULES });
    expect(view!.loanCapacity).toBe(LOAN_RULES.maxDebt);
    expect(view!.loans).toEqual([]);
    expect(allText(root)).toContain('Borrow and repay');
    expect(allText(root)).toContain('No active loans');

    const amounts = byAction(root, 'borrow').map((el) => Number(el.dataset.amount));
    expect(amounts).toContain(500);
    expect(amounts).toContain(1_000);
    expect(amounts).toContain(5_000);
    expect(amounts).toContain(10_000);
    expect(byAction(root, 'borrow').every((el) => !el.disabled)).toBe(true);

    const borrow1000 = button(root, 'borrow', 1_000);
    expect(borrow1000).toBeDefined();
    borrow1000!.click();
    const firstLoan = getActiveLoans(sim.state)[0]!;
    expect(sim.state.money).toBe(51_000);
    expect(sim.state.company.debt).toBe(1_000);
    expect(sim.state.ledger.at(-1)).toEqual({
      id: sim.state.nextId - 1,
      day: 0,
      category: 'loan_received',
      amount: 1_000,
      refId: firstLoan.id,
      note: 'Loan received',
    });
    expect(panel.getView()!.loans.length).toBe(1);
    expect(panel.getView()!.loanCapacity).toBe(19_000);
    expect(allText(root)).toContain('Borrowed $1,000.');
    expect(allText(root)).toContain('Loan #');

    // The second loan leaves room for a $9,000 max offer below the $20,000 debt limit.
    button(root, 'borrow', 10_000)!.click();
    expect(sim.state.company.debt).toBe(11_000);
    expect(panel.getView()!.loanCapacity).toBe(9_000);
    expect(button(root, 'borrow', 10_000)!.disabled).toBe(true);
    const maxButton = button(root, 'borrow', 9_000);
    expect(maxButton).toBeDefined();
    expect(maxButton!.textContent).toContain('Borrow max');
    expect(maxButton!.disabled).toBe(false);
    maxButton!.click();
    expect(sim.state.company.debt).toBe(20_000);
    expect(getActiveLoans(sim.state).length).toBe(3);
    expect(panel.getView()!.loanCapacity).toBe(0);
    expect(byAction(root, 'borrow').every((el) => el.disabled)).toBe(true);
    const before = JSON.stringify(sim.state);
    byAction(root, 'borrow')[0]!.click();
    expect(JSON.stringify(sim.state)).toBe(before);
    expect(allText(root)).toContain('Cannot borrow: at most 3 active loans.');
    expect(validateLoans(sim.state)).toEqual([]);
  });

  test('hard difficulty limits apply to borrow buttons and actions', () => {
    const sim = Simulation.newGame(42);
    expect(applyDifficulty(sim.state, 'hard').ok).toBe(true);
    expect(sim.state.money).toBe(25_000);
    const { panel, root } = setupPanel(sim);
    const view = panel.getView()!;
    expect(view.loanRules).toEqual({
      minLoan: 500,
      maxLoan: 5_000,
      maxDebt: 8_000,
      maxActiveLoans: 2,
      dailyInterestRate: LOAN_RULES.dailyInterestRate,
    });
    expect(view.loanCapacity).toBe(8_000);
    expect(byAction(root, 'borrow').map((el) => Number(el.dataset.amount))).toEqual([
      500, 1_000, 5_000,
    ]);

    button(root, 'borrow', 5_000)!.click();
    expect(sim.state.company.debt).toBe(5_000);
    expect(panel.getView()!.loanCapacity).toBe(3_000);
    expect(button(root, 'borrow', 5_000)!.disabled).toBe(true);
    const maxButton = button(root, 'borrow', 3_000);
    expect(maxButton).toBeDefined();
    expect(maxButton!.textContent).toContain('Borrow max');
    maxButton!.click();
    expect(sim.state.company.debt).toBe(8_000);
    expect(sim.state.money).toBe(25_000 + 8_000);
    expect(byAction(root, 'borrow').every((el) => el.disabled)).toBe(true);
    expect(panel.borrow(500)).toMatchObject({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    expect(sim.state.company.debt).toBe(8_000);
    expect(validateLoans(sim.state)).toEqual([]);
  });

  test('repay buttons obey cash and close a paid loan', () => {
    const sim = Simulation.newGame(43);
    const { panel, root } = setupPanel(sim);
    button(root, 'borrow', 1_000)!.click();
    const loanId = getActiveLoans(sim.state)[0]!.id;

    sim.state.money = 150;
    panel.update({ state: sim.state });
    expect(byAction(root, 'repay').length).toBeGreaterThan(0);
    expect(button(root, 'repay', 100, loanId)!.disabled).toBe(false);
    expect(button(root, 'repay', 500, loanId)!.disabled).toBe(true);
    expect(button(root, 'repay', 1_000, loanId)!.disabled).toBe(true);
    expect(button(root, 'repay', 500, loanId)!.title).toContain('not enough cash');
    const beforeShort = JSON.stringify(sim.state);
    button(root, 'repay', 500, loanId)!.click();
    expect(JSON.stringify(sim.state)).toBe(beforeShort);

    button(root, 'repay', 100, loanId)!.click();
    expect(sim.state.money).toBe(50);
    expect(sim.state.company.debt).toBe(900);
    expect(getActiveLoans(sim.state)[0]).toMatchObject({
      balance: 900,
      principalRepaid: 100,
      status: 'active',
    });
    expect(sim.state.ledger.at(-1)).toMatchObject({
      category: 'loan_repayment',
      amount: -100,
      refId: loanId,
    });
    expect(panel.getView()!.loans[0]).toMatchObject({ id: loanId, balance: 900 });

    // No cash: every repay button is disabled and a click changes nothing.
    sim.state.money = 0;
    panel.update({ state: sim.state });
    expect(byAction(root, 'repay').every((el) => el.disabled)).toBe(true);
    const beforeZero = JSON.stringify(sim.state);
    byAction(root, 'repay')[0]!.click();
    expect(JSON.stringify(sim.state)).toBe(beforeZero);

    // Enough cash: Repay full closes the loan, clears debt and removes the row.
    sim.state.money = 2_000;
    panel.update({ state: sim.state });
    const full = byAction(root, 'repay').find((el) => el.dataset.full === '1')!;
    expect(full).toBeDefined();
    expect(Number(full.dataset.amount)).toBe(900);
    full.click();
    expect(sim.state.money).toBe(1_100);
    expect(sim.state.company.debt).toBe(0);
    expect(getActiveLoans(sim.state)).toEqual([]);
    expect(sim.state.ledger.at(-1)).toMatchObject({
      category: 'loan_repayment',
      amount: -900,
      refId: loanId,
    });
    expect(panel.getView()!.loans).toEqual([]);
    expect(byAction(root, 'repay')).toEqual([]);
    expect(allText(root)).toContain('No active loans');
    expect(allText(root)).toContain(`Loan #${loanId} paid off.`);
    expect(validateLoans(sim.state)).toEqual([]);
  });

  test('live panel turns on tick interest: one row per loan per day and never twice', () => {
    const sim = Simulation.newGame(44);
    const { panel, root } = setupPanel(sim);
    button(root, 'borrow', 1_000)!.click();
    const firstLoan = getActiveLoans(sim.state)[0]!;
    expect(sim.state.money).toBe(51_000);

    tickDay(sim);
    expect(sim.state.day).toBe(1);
    const dayOne = sim.state.ledger.filter(
      (entry) => entry.category === 'loan_interest' && entry.day === 1,
    );
    expect(dayOne.length).toBe(1);
    expect(dayOne[0]).toMatchObject({
      refId: firstLoan.id,
      amount: -1,
      note: 'Daily loan interest',
    });
    expect(firstLoan.interestPaid).toBe(1);
    expect(firstLoan.lastInterestDay).toBe(1);
    expect(sim.state.money).toBe(50_999);
    expect(sim.state.company.debt).toBe(1_000);

    // Refreshing the panel and calling accrual again on the same day posts nothing new.
    const count = sim.state.ledger.length;
    panel.update({ state: sim.state });
    expect(accrueDailyInterest(sim.state)).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(sim.state.ledger.length).toBe(count);

    // A second loan gets its own row on the next day, still one row per loan per day.
    button(root, 'borrow', 500)!.click();
    const secondLoan = getActiveLoans(sim.state).find((loan) => loan.id !== firstLoan.id)!;
    tickDay(sim);
    expect(sim.state.day).toBe(2);
    const dayTwo = sim.state.ledger.filter(
      (entry) => entry.category === 'loan_interest' && entry.day === 2,
    );
    expect(dayTwo.map((entry) => entry.refId)).toEqual([firstLoan.id, secondLoan.id]);
    expect(dayTwo.map((entry) => entry.amount)).toEqual([-1, -1]);
    expect(firstLoan.interestPaid).toBe(2);
    expect(secondLoan.interestPaid).toBe(1);
    expect(sim.state.money).toBe(50_999 + 500 - 2);
    expect(validateLoans(sim.state)).toEqual([]);
  });

  test('difficulty loan limits and loan-book debt survive save and load', () => {
    const sim = Simulation.newGame(45);
    expect(applyDifficulty(sim.state, 'hard').ok).toBe(true);
    const { root } = setupPanel(sim);
    button(root, 'borrow', 5_000)!.click();
    const maxButton = button(root, 'borrow', 3_000);
    expect(maxButton).toBeDefined();
    maxButton!.click();
    expect(getTotalDebt(sim.state)).toBe(8_000);
    expect(sim.state.money).toBe(33_000);
    tickDay(sim);
    expect(sim.state.money).toBe(33_000 - 5 - 3);
    expect(sim.state.company.debt).toBe(getTotalDebt(sim.state));

    const validated = validateGameState(JSON.parse(JSON.stringify(sim.state)));
    expect(validated).not.toBeNull();
    expect(validated!.company.debt).toBe(8_000);
    expect(validateLoans(validated)).toEqual([]);

    const restored = Simulation.newGame(46);
    restored.loadState(validated!);
    expect(getDifficulty(restored.state)).toBe('hard');
    expect(getLoanRulesForState(restored.state)).toEqual({
      minLoan: 500,
      maxLoan: 5_000,
      maxDebt: 8_000,
      maxActiveLoans: 2,
      dailyInterestRate: LOAN_RULES.dailyInterestRate,
    });
    expect(getTotalDebt(restored.state)).toBe(8_000);
    expect(restored.state.company.debt).toBe(getTotalDebt(restored.state));
    expect(validateLoans(restored.state)).toEqual([]);

    const view = buildFinancePanelView({ state: restored.state });
    expect(view.loanRules.maxLoan).toBe(5_000);
    expect(view.loanRules.maxDebt).toBe(8_000);
    expect(view.loans.length).toBe(2);
    expect(view.loanCapacity).toBe(0);

    // The restored hard game still enforces hard limits and continues live interest.
    const restoredPanel = createFinancePanel();
    const restoredRoot = fakeEl();
    restoredPanel.mount(restoredRoot as unknown as HTMLElement);
    restoredPanel.update({ state: restored.state });
    expect(
      byAction(restoredRoot, 'borrow').every(
        (el) => el.disabled || Number(el.dataset.amount) <= 5_000,
      ),
    ).toBe(true);
    expect(restoredPanel.borrow(500)).toMatchObject({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    const beforeDay = restored.state.ledger.filter(
      (entry) => entry.category === 'loan_interest',
    ).length;
    tickDay(restored);
    const afterDay = restored.state.ledger.filter((entry) => entry.category === 'loan_interest');
    expect(afterDay.length).toBe(beforeDay + 2);
    expect(afterDay.at(-1)!.day).toBe(2);
    expect(restored.state.company.debt).toBe(getTotalDebt(restored.state));

    const smallLoan = getActiveLoans(restored.state).find((loan) => loan.balance === 3_000)!;
    expect(restoredPanel.repay(smallLoan.id, 3_000).ok).toBe(true);
    expect(restoredPanel.borrow(3_001)).toMatchObject({
      ok: false,
      error: 'Total debt cannot pass $8000.',
    });
    expect(restoredPanel.borrow(3_000).ok).toBe(true);
    expect(getTotalDebt(restored.state)).toBe(8_000);
    expect(restored.state.company.debt).toBe(getTotalDebt(restored.state));
    expect(validateLoans(restored.state)).toEqual([]);
  });
});
