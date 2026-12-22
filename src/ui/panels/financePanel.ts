import { DEFAULT_LEDGER_NOTES } from '../../sim/economy/ledger';
import { companyValueBreakdown } from '../../sim/economy/companyValue';
import {
  LOAN_RULES,
  accrueDailyInterest,
  activateLiveLoans,
  borrowLoan,
  getActiveLoans,
  getDailyInterest,
  getLoanRulesForState,
  getLoanTotals,
  getTotalDebt,
  repayLoan,
  type LoanActionResult,
  type LoanRules,
} from '../../sim/economy/loans';
import {
  buildGameReports,
  reportsToGraph,
  type CompanyReports,
  type ReportGraphSeries,
  type ReportOptions,
} from '../../sim/economy/reports';
import type { VehicleRegistry } from '../../sim/unlocks/registry';
import type { GameState } from '../../sim/types';
import { formatMoney } from '../core/widgets';
import { DEALERSHIP_VEHICLE_REGISTRY } from './dealership';

// UI-007 finance panel and graphs. Plain TypeScript and DOM APIs only, no Three.js.
// Reads ECO-005 company reports (buildGameReports + reportsToGraph), ECO loans totals and the
// company value breakdown. The panel shows cash, debt, income, expenses, profit and the
// company value inputs (cash, resale, infrastructure, contracts, debt, total). Graphs are
// built from the report graph series and downsample long ranges so labels stay readable.
// ECO-013 adds live borrow and repay controls: preset and max borrow buttons and per-loan
// repay buttons that obey cash, the difficulty limits and the shared loan rules.

const DEFAULT_MAX_CHART_POINTS = 24;

export interface FinancePanelInput {
  readonly state: GameState;
  readonly options?: ReportOptions;
  readonly infrastructureValue?: number;
  readonly contractValue?: number;
  readonly registry?: VehicleRegistry;
  readonly maxChartPoints?: number;
}

export interface FinanceSummaryView {
  readonly cash: number;
  readonly debt: number;
  readonly income: number;
  readonly expenses: number;
  readonly profit: number;
  readonly companyValue: number;
  readonly activeLoans: number;
  readonly loanInterestPaid: number;
  readonly reportDays: number;
}

export type FinanceValueInputKey =
  | 'cash'
  | 'resale'
  | 'infrastructure'
  | 'contracts'
  | 'debt'
  | 'total';

export interface FinanceValueInputRow {
  readonly key: FinanceValueInputKey;
  readonly label: string;
  readonly amount: number;
}

export interface FinanceChartPoint {
  readonly label: string;
  readonly fromDay: number;
  readonly toDay: number;
  readonly income: number;
  readonly expenses: number;
  readonly profit: number;
  readonly cash: number;
  readonly fleetVehicles: number;
}

export interface FinanceChartView {
  readonly id: 'profit' | 'cash';
  readonly title: string;
  readonly description: string;
  readonly points: readonly FinanceChartPoint[];
  readonly min: number;
  readonly max: number;
  readonly maxAbs: number;
  readonly summary: string;
}

export interface FinanceCategoryRow {
  readonly category: string;
  readonly label: string;
  readonly kind: 'income' | 'expense';
  readonly amount: number;
}

export interface FinanceDayRow {
  readonly day: number;
  readonly income: number;
  readonly expenses: number;
  readonly profit: number;
  readonly cash: number;
  readonly vehicles: number;
}

export interface FinanceLoanRow {
  readonly id: number;
  readonly balance: number;
  readonly dailyRate: number;
  readonly dailyInterest: number;
  readonly takenDay: number;
  readonly interestPaid: number;
}

export interface FinanceLoanRulesView {
  readonly minLoan: number;
  readonly maxLoan: number;
  readonly maxDebt: number;
  readonly maxActiveLoans: number;
  readonly dailyInterestRate: number;
}

export interface FinancePanelView {
  readonly summary: FinanceSummaryView;
  readonly valueInputs: readonly FinanceValueInputRow[];
  readonly charts: readonly FinanceChartView[];
  readonly categories: readonly FinanceCategoryRow[];
  readonly days: readonly FinanceDayRow[];
  readonly fromDay: number;
  readonly toDay: number;
  readonly reports: CompanyReports;
  readonly graph: ReportGraphSeries;
  readonly loans: readonly FinanceLoanRow[];
  readonly loanRules: FinanceLoanRulesView;
  readonly loanCapacity: number;
}

function formatSigned(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${formatMoney(rounded)}`;
  if (rounded < 0) return `-${formatMoney(Math.abs(rounded))}`;
  return formatMoney(0);
}

function categoryLabel(category: string): string {
  const notes = DEFAULT_LEDGER_NOTES as Readonly<Record<string, string>>;
  return notes[category] ?? category;
}

function clampMaxPoints(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_MAX_CHART_POINTS;
  const rounded = Math.floor(value);
  if (rounded < 2) return 2;
  if (rounded > 120) return 120;
  return rounded;
}

function aggregateGraph(graph: ReportGraphSeries, maxPoints: number): FinanceChartPoint[] {
  const count = graph.days.length;
  if (count === 0) return [];
  const size = Math.max(1, Math.ceil(count / maxPoints));
  const points: FinanceChartPoint[] = [];
  for (let start = 0; start < count; start += size) {
    const end = Math.min(count, start + size);
    let income = 0;
    let expenses = 0;
    let profit = 0;
    for (let i = start; i < end; i++) {
      income += graph.income[i] ?? 0;
      expenses += graph.expenses[i] ?? 0;
      profit += graph.profit[i] ?? 0;
    }
    const fromDay = graph.days[start] ?? 0;
    const toDay = graph.days[end - 1] ?? fromDay;
    const cash = round2(graph.cash[end - 1] ?? 0);
    const fleetVehicles = graph.fleetVehicles[end - 1] ?? 0;
    points.push(
      Object.freeze({
        label: fromDay === toDay ? `Day ${fromDay}` : `Days ${fromDay}–${toDay}`,
        fromDay,
        toDay,
        income: round2(income),
        expenses: round2(expenses),
        profit: round2(profit),
        cash,
        fleetVehicles,
      }),
    );
  }
  return points;
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function summarizeDays(points: readonly FinanceChartPoint[]): string {
  if (points.length === 0) return 'No report data yet.';
  return `Days ${points[0]?.fromDay ?? 0}–${points[points.length - 1]?.toDay ?? 0}`;
}

function profitChart(points: readonly FinanceChartPoint[], reports: CompanyReports): FinanceChartView {
  const values: number[] = [];
  for (const point of points) values.push(point.income, point.expenses, point.profit);
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const maxAbs = Math.max(1, Math.abs(min), Math.abs(max));
  const best = points.reduce<FinanceChartPoint | null>(
    (current, point) => (current === null || point.profit > current.profit ? point : current),
    null,
  );
  const summary =
    `${summarizeDays(points)} · Income ${formatMoney(reports.totals.income)} · ` +
    `Expenses ${formatMoney(reports.totals.expenses)} · Profit ${formatSigned(reports.totals.profit)}` +
    (best ? ` · Best ${best.label} ${formatSigned(best.profit)}` : '');
  return Object.freeze({
    id: 'profit',
    title: 'Income, expenses and profit',
    description: 'Bars per day range: income, expenses and profit from the company report.',
    points: Object.freeze(points.map((point) => Object.freeze({ ...point }))),
    min,
    max,
    maxAbs,
    summary,
  });
}

function cashChart(points: readonly FinanceChartPoint[], reports: CompanyReports): FinanceChartView {
  const values = points.map((point) => point.cash);
  const max = Math.max(...values, reports.closingCash, 0);
  const min = Math.min(...values, reports.openingCash, 0);
  const maxAbs = Math.max(1, Math.abs(min), Math.abs(max));
  const summary =
    `${summarizeDays(points)} · Opening cash ${formatMoney(reports.openingCash)} · ` +
    `Closing cash ${formatMoney(reports.closingCash)} · Low ${formatMoney(min)} · High ${formatMoney(max)}`;
  return Object.freeze({
    id: 'cash',
    title: 'Cash balance',
    description: 'End-of-day cash balance from the company report.',
    points: Object.freeze(points.map((point) => Object.freeze({ ...point }))),
    min,
    max,
    maxAbs,
    summary,
  });
}

function buildValueInputs(
  cash: number,
  breakdown: ReturnType<typeof companyValueBreakdown>,
): FinanceValueInputRow[] {
  const rows: FinanceValueInputRow[] = [
    { key: 'cash', label: 'Cash', amount: cash },
    { key: 'resale', label: 'Vehicle resale', amount: breakdown.resale },
    { key: 'infrastructure', label: 'Infrastructure', amount: breakdown.infrastructure },
    { key: 'contracts', label: 'Contracts', amount: breakdown.contracts },
    { key: 'debt', label: 'Debt', amount: -breakdown.debt },
    { key: 'total', label: 'Company value', amount: breakdown.total },
  ];
  return rows.map((row) => Object.freeze(row));
}

// Pure finance view builder used by the panel and by tests.
export function buildFinancePanelView(input: FinancePanelInput): FinancePanelView {
  if (!input || typeof input !== 'object' || !input.state) {
    throw new TypeError('Finance panel needs a game state.');
  }
  const state = input.state;
  const options: ReportOptions = { currentDay: state.day, ...(input.options ?? {}) };
  const reports = buildGameReports(state, options);
  const graph = reportsToGraph(reports);
  const maxPoints = clampMaxPoints(input.maxChartPoints);
  const points = aggregateGraph(graph, maxPoints);

  const cash = typeof state.money === 'number' && Number.isFinite(state.money) ? state.money : 0;
  const loanDebt = getTotalDebt(state);
  const companyDebt =
    state.company && typeof state.company.debt === 'number' && Number.isFinite(state.company.debt)
      ? state.company.debt
      : 0;
  const debt = Math.max(loanDebt, companyDebt);
  const registry = input.registry ?? DEALERSHIP_VEHICLE_REGISTRY;
  const breakdown = companyValueBreakdown({
    cash,
    vehicles: Array.isArray(state.vehicles) ? state.vehicles : [],
    registry,
    infrastructure: input.infrastructureValue ?? 0,
    contracts: input.contractValue ?? 0,
    debt,
  });
  const loanTotals = getLoanTotals(state);
  let loanRules: LoanRules;
  try {
    loanRules = getLoanRulesForState(state);
  } catch {
    // Unknown stored difficulty: show the shared defaults; borrow actions still report it.
    loanRules = { ...LOAN_RULES };
  }
  const loanRows: FinanceLoanRow[] = [];
  for (const loan of getActiveLoans(state)) {
    loanRows.push(
      Object.freeze({
        id: loan.id,
        balance: loan.balance,
        dailyRate: loan.dailyRate,
        dailyInterest: getDailyInterest(loan.balance, loan.dailyRate),
        takenDay: loan.takenDay,
        interestPaid: loan.interestPaid,
      }),
    );
  }
  const loanCapacity = Math.max(0, loanRules.maxDebt - loanDebt);

  const summary: FinanceSummaryView = Object.freeze({
    cash,
    debt: breakdown.debt,
    income: reports.totals.income,
    expenses: reports.totals.expenses,
    profit: reports.totals.profit,
    companyValue: breakdown.total,
    activeLoans: loanTotals.activeCount,
    loanInterestPaid: loanTotals.interestPaid,
    reportDays: reports.days.length,
  });

  const categories: FinanceCategoryRow[] = [];
  for (const [category, amount] of Object.entries(reports.incomeByCategory)) {
    categories.push(Object.freeze({ category, label: categoryLabel(category), kind: 'income', amount }));
  }
  for (const [category, amount] of Object.entries(reports.expensesByCategory)) {
    categories.push(Object.freeze({ category, label: categoryLabel(category), kind: 'expense', amount }));
  }
  categories.sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  const days: FinanceDayRow[] = reports.days.map((row) =>
    Object.freeze({
      day: row.day,
      income: row.income,
      expenses: row.expenses,
      profit: row.profit,
      cash: row.cash,
      vehicles: row.fleet?.vehicleCount ?? 0,
    }),
  );

  const charts = Object.freeze([
    profitChart(points, reports),
    cashChart(points, reports),
  ]);

  return Object.freeze({
    summary,
    valueInputs: Object.freeze(buildValueInputs(cash, breakdown)),
    charts,
    categories: Object.freeze(categories),
    days: Object.freeze(days),
    fromDay: reports.fromDay,
    toDay: reports.toDay,
    reports,
    graph,
    loans: Object.freeze(loanRows),
    loanRules: Object.freeze({ ...loanRules }),
    loanCapacity,
  });
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export class FinancePanel {
  private root: HTMLElement | null = null;
  private input: FinancePanelInput | null = null;
  private view: FinancePanelView | null = null;
  private notice: { kind: 'info' | 'error'; text: string } | null = null;

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Finance panel needs a root element.');
    }
    this.root = root;
    this.render();
  }

  unmount(): void {
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  update(input: FinancePanelInput): void {
    this.input = input;
    if (input && input.state) {
      // ECO-013: the panel is the live owner of the loan book. Opening it turns on daily
      // interest in the core tick and settles any full days since the last interest day.
      activateLiveLoans(input.state);
      accrueDailyInterest(input.state);
    }
    this.view = buildFinancePanelView(input);
    this.render();
  }

  refresh(): void {
    if (this.input) this.update(this.input);
  }

  getView(): FinancePanelView | null {
    return this.view;
  }

  // Borrow through the shared loan rules (difficulty limits apply) and refresh the panel.
  borrow(amount: number): LoanActionResult {
    const input = this.input;
    if (!input) {
      this.notice = { kind: 'error', text: 'Finance data is not ready yet.' };
      return { ok: false, error: 'Finance data is not ready yet.' };
    }
    const result = borrowLoan(input.state, { amount });
    this.notice = result.ok
      ? { kind: 'info', text: `Borrowed ${formatMoney(amount)}.` }
      : { kind: 'error', text: `Borrow failed: ${result.error ?? 'not allowed.'}` };
    this.update(input);
    return result;
  }

  // Repay one loan through the shared repayment checks and refresh the panel.
  repay(loanId: number, amount: number): LoanActionResult {
    const input = this.input;
    if (!input) {
      this.notice = { kind: 'error', text: 'Finance data is not ready yet.' };
      return { ok: false, error: 'Finance data is not ready yet.' };
    }
    const result = repayLoan(input.state, { loanId, amount });
    if (result.ok) {
      const paidOff = result.loan?.status === 'paid';
      this.notice = {
        kind: 'info',
        text: paidOff
          ? `Loan #${loanId} paid off.`
          : `Repaid ${formatMoney(amount)} on loan #${loanId}.`,
      };
    } else {
      this.notice = { kind: 'error', text: `Repayment failed: ${result.error ?? 'not allowed.'}` };
    }
    this.update(input);
    return result;
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    root.replaceChildren();
    const view = this.view;
    if (!view) {
      const empty = el('p', 'finance-empty');
      empty.textContent = 'Finance data is not ready yet.';
      root.append(empty);
      return;
    }
    const panel = el('div', 'finance-panel');
    const header = el('div', 'finance-head');
    const title = el('h2', 'finance-title');
    title.textContent = 'Finance';
    const range = el('span', 'finance-range');
    range.textContent = `Days ${view.fromDay}–${view.toDay}`;
    header.append(title, range);
    panel.append(header);

    const summary = el('div', 'finance-summary-grid');
    const stats: Array<{ key: string; label: string; value: string; cls?: string }> = [
      { key: 'cash', label: 'Cash', value: formatMoney(view.summary.cash) },
      { key: 'debt', label: 'Debt', value: formatMoney(view.summary.debt) },
      { key: 'income', label: 'Income', value: formatMoney(view.summary.income) },
      { key: 'expenses', label: 'Expenses', value: formatMoney(view.summary.expenses) },
      {
        key: 'profit',
        label: 'Profit',
        value: formatSigned(view.summary.profit),
        cls: view.summary.profit < 0 ? 'negative' : view.summary.profit > 0 ? 'positive' : '',
      },
      { key: 'company-value', label: 'Company value', value: formatMoney(view.summary.companyValue) },
    ];
    for (const stat of stats) {
      const cell = el('div', `finance-stat${stat.cls ? ` ${stat.cls}` : ''}`);
      cell.dataset.metric = stat.key;
      const label = el('span', 'finance-stat-label');
      label.textContent = stat.label;
      const value = el('strong', 'finance-stat-value');
      value.textContent = stat.value;
      cell.append(label, value);
      summary.append(cell);
    }
    panel.append(summary);

    const valueSection = el('section', 'finance-company-value');
    const valueTitle = el('h3', 'finance-section-title');
    valueTitle.textContent = 'Company value inputs';
    const valueList = el('div', 'finance-value-inputs');
    for (const row of view.valueInputs) {
      const item = el('div', `finance-value-input${row.key === 'total' ? ' total' : ''}`);
      item.dataset.input = row.key;
      const label = el('span', 'finance-value-label');
      label.textContent = row.label;
      const amount = el('span', 'finance-value-amount');
      amount.textContent = formatSigned(row.amount);
      item.append(label, amount);
      valueList.append(item);
    }
    valueSection.append(valueTitle, valueList);
    panel.append(valueSection);

    const loans = el('p', 'finance-loans');
    loans.textContent =
      `Active loans: ${view.summary.activeLoans} · Outstanding debt ${formatMoney(view.summary.debt)} · ` +
      `Interest paid ${formatMoney(view.summary.loanInterestPaid)} · ` +
      `Fleet vehicles: ${view.reports.fleetSnapshot.vehicleCount}`;
    panel.append(loans);
    panel.append(this.renderLoanControls(view));

    const charts = el('section', 'finance-charts');
    const chartsTitle = el('h3', 'finance-section-title');
    chartsTitle.textContent = 'Graphs';
    charts.append(chartsTitle);
    for (const chart of view.charts) charts.append(this.renderChart(chart));
    panel.append(charts);

    panel.append(this.renderCategories(view));
    panel.append(this.renderDays(view));

    root.append(panel);
  }

  private renderLoanControls(view: FinancePanelView): HTMLElement {
    const section = el('section', 'finance-loan-controls');
    const title = el('h3', 'finance-section-title');
    title.textContent = 'Borrow and repay';
    section.append(title);
    const rules = view.loanRules;
    const ruleLine = el('p', 'finance-loan-rules');
    ruleLine.textContent =
      `Loan limits: ${formatMoney(rules.minLoan)} to ${formatMoney(rules.maxLoan)} per loan · ` +
      `${rules.maxActiveLoans} active loans max · ${formatMoney(rules.maxDebt)} debt max · ` +
      `${(rules.dailyInterestRate * 100).toFixed(2)}% per day · ` +
      `Borrow capacity ${formatMoney(view.loanCapacity)}`;
    section.append(ruleLine);

    if (this.notice) {
      const notice = el('p', `finance-loan-message ${this.notice.kind}`);
      notice.dataset.kind = this.notice.kind;
      notice.textContent = this.notice.text;
      section.append(notice);
    }

    const makeButton = (
      className: string,
      text: string,
      enabled: boolean,
      reason: string,
    ): HTMLButtonElement => {
      const button = el('button', className);
      button.type = 'button';
      button.textContent = text;
      button.disabled = !enabled;
      button.title = enabled ? text : `${text}: ${reason}`;
      button.setAttribute('aria-label', button.title);
      return button;
    };

    const activeCount = view.loans.length;
    const maxedLoans = activeCount >= rules.maxActiveLoans;
    const noCapacity = view.loanCapacity < rules.minLoan;
    const borrowBlock = el('div', 'finance-borrow');
    const borrowTitle = el('h4', 'finance-loan-subtitle');
    borrowTitle.textContent = 'Borrow';
    borrowBlock.append(borrowTitle);
    const borrowHint = el('p', 'finance-borrow-hint');
    if (maxedLoans) {
      borrowHint.textContent = `Cannot borrow: at most ${rules.maxActiveLoans} active loans.`;
    } else if (noCapacity) {
      borrowHint.textContent =
        `Cannot borrow: debt limit ${formatMoney(rules.maxDebt)} leaves less than the minimum loan ` +
        `${formatMoney(rules.minLoan)}.`;
    } else {
      borrowHint.textContent =
        `Cash ${formatMoney(view.summary.cash)} · Borrow capacity ${formatMoney(view.loanCapacity)}.`;
    }
    borrowBlock.append(borrowHint);
    const borrowActions = el('div', 'finance-borrow-actions');
    const borrowAmounts: number[] = [];
    const addBorrow = (amount: number): void => {
      if (!Number.isInteger(amount) || amount < rules.minLoan || amount > rules.maxLoan) return;
      if (borrowAmounts.includes(amount)) return;
      borrowAmounts.push(amount);
    };
    addBorrow(rules.minLoan);
    addBorrow(1_000);
    addBorrow(5_000);
    addBorrow(10_000);
    addBorrow(rules.maxLoan);
    const maxBorrow = Math.min(rules.maxLoan, Math.floor(view.loanCapacity));
    const showMaxBorrow = maxBorrow >= rules.minLoan && !borrowAmounts.includes(maxBorrow);
    if (showMaxBorrow) borrowAmounts.push(maxBorrow);
    borrowAmounts.sort((a, b) => a - b);
    const borrowReason = maxedLoans
      ? `at most ${rules.maxActiveLoans} active loans.`
      : `debt limit ${formatMoney(rules.maxDebt)} reached.`;
    for (const amount of borrowAmounts) {
      const label =
        showMaxBorrow && amount === maxBorrow
          ? `Borrow max ${formatMoney(amount)}`
          : `Borrow ${formatMoney(amount)}`;
      const enabled = !maxedLoans && amount <= view.loanCapacity;
      const button = makeButton('finance-borrow-btn', label, enabled, borrowReason);
      button.dataset.action = 'borrow';
      button.dataset.amount = String(amount);
      button.addEventListener('click', () => {
        this.borrow(amount);
      });
      borrowActions.append(button);
    }
    borrowBlock.append(borrowActions);
    section.append(borrowBlock);

    const repayBlock = el('div', 'finance-repay');
    const repayTitle = el('h4', 'finance-loan-subtitle');
    repayTitle.textContent = 'Active loans';
    repayBlock.append(repayTitle);
    if (view.loans.length === 0) {
      const empty = el('p', 'finance-no-loans');
      empty.textContent = 'No active loans.';
      repayBlock.append(empty);
    } else {
      for (const loan of view.loans) {
        const row = el('div', 'finance-loan-row');
        row.dataset.loanId = String(loan.id);
        const info = el('span', 'finance-loan-info');
        info.textContent =
          `Loan #${loan.id}: balance ${formatMoney(loan.balance)} · ` +
          `${(loan.dailyRate * 100).toFixed(2)}% per day (${formatMoney(loan.dailyInterest)} per day) · ` +
          `interest paid ${formatMoney(loan.interestPaid)} · taken day ${loan.takenDay}`;
        row.append(info);
        const repayActions = el('div', 'finance-repay-actions');
        const repayAmounts: number[] = [];
        const addRepay = (amount: number): void => {
          const whole = Math.floor(amount);
          if (whole < 1 || whole > loan.balance) return;
          if (repayAmounts.includes(whole)) return;
          repayAmounts.push(whole);
        };
        addRepay(100);
        addRepay(500);
        addRepay(loan.balance);
        addRepay(Math.min(loan.balance, Math.floor(view.summary.cash)));
        repayAmounts.sort((a, b) => a - b);
        for (const amount of repayAmounts) {
          const isFull = amount === loan.balance;
          const label = isFull ? `Repay full ${formatMoney(amount)}` : `Repay ${formatMoney(amount)}`;
          const enabled = view.summary.cash >= amount;
          const button = makeButton('finance-repay-btn', label, enabled, 'not enough cash.');
          button.dataset.action = 'repay';
          button.dataset.loanId = String(loan.id);
          button.dataset.amount = String(amount);
          button.dataset.full = isFull ? '1' : '0';
          button.addEventListener('click', () => {
            this.repay(loan.id, amount);
          });
          repayActions.append(button);
        }
        row.append(repayActions);
        repayBlock.append(row);
      }
    }
    section.append(repayBlock);
    return section;
  }

  private renderChart(chart: FinanceChartView): HTMLElement {
    const section = el('section', `finance-chart finance-chart-${chart.id}`);
    section.dataset.chart = chart.id;
    section.setAttribute('role', 'img');
    section.setAttribute('aria-label', `${chart.title}. ${chart.summary}`);
    const title = el('h4', 'finance-chart-title');
    title.textContent = chart.title;
    const summary = el('p', 'finance-chart-summary');
    summary.textContent = chart.summary;
    section.append(title, summary);

    if (chart.points.length === 0) {
      const empty = el('p', 'finance-chart-empty');
      empty.textContent = 'No report data yet.';
      section.append(empty);
      return section;
    }

    const bars = el('div', 'finance-chart-bars');
    bars.style.display = 'flex';
    bars.style.alignItems = 'flex-end';
    bars.style.gap = '4px';
    bars.style.height = '140px';
    bars.style.padding = '4px';
    bars.style.background = '#141a20';
    bars.style.borderRadius = '4px';
    for (const point of chart.points) {
      const pointEl = el('div', 'finance-chart-point');
      pointEl.dataset.day = String(point.fromDay);
      pointEl.dataset.label = point.label;
      pointEl.style.flex = '1';
      pointEl.style.display = 'flex';
      pointEl.style.flexDirection = 'column';
      pointEl.style.alignItems = 'stretch';
      pointEl.style.justifyContent = 'flex-end';
      pointEl.style.gap = '2px';
      pointEl.style.minWidth = '0';

      const detail =
        chart.id === 'profit'
          ? `Income ${formatMoney(point.income)} · Expenses ${formatMoney(point.expenses)} · Profit ${formatSigned(point.profit)}`
          : `Cash ${formatMoney(point.cash)} · Fleet ${point.fleetVehicles}`;
      pointEl.title = `${point.label}: ${detail}`;
      pointEl.setAttribute('aria-label', `${point.label}: ${detail}`);

      const group = el('div', 'finance-chart-group');
      group.style.display = 'flex';
      group.style.alignItems = 'flex-end';
      group.style.gap = '2px';
      group.style.height = '108px';
      if (chart.id === 'profit') {
        group.append(
          this.bar('income', point.income, chart.maxAbs, '#4caf50', `Income ${formatMoney(point.income)}`),
          this.bar('expenses', point.expenses, chart.maxAbs, '#e05a5a', `Expenses ${formatMoney(point.expenses)}`),
          this.bar('profit', Math.abs(point.profit), chart.maxAbs, point.profit < 0 ? '#d97706' : '#6fb7ff', `Profit ${formatSigned(point.profit)}`),
        );
      } else {
        group.append(this.bar('cash', Math.abs(point.cash), chart.maxAbs, '#6fb7ff', `Cash ${formatMoney(point.cash)}`));
      }
      const label = el('span', 'finance-chart-day');
      label.textContent = point.label;
      label.style.fontSize = '9px';
      label.style.whiteSpace = 'nowrap';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      pointEl.append(group, label);
      bars.append(pointEl);
    }
    section.append(bars);
    return section;
  }

  private bar(
    series: string,
    value: number,
    maxAbs: number,
    color: string,
    label: string,
  ): HTMLElement {
    const bar = el('div', `finance-bar ${series}`);
    bar.dataset.series = series;
    bar.dataset.value = String(value);
    bar.title = label;
    bar.setAttribute('aria-label', label);
    bar.style.flex = '1';
    bar.style.minWidth = '2px';
    bar.style.height = `${Math.max(0, Math.min(100, (value / maxAbs) * 100)).toFixed(1)}%`;
    bar.style.background = color;
    bar.style.borderRadius = '1px 1px 0 0';
    return bar;
  }

  private renderCategories(view: FinancePanelView): HTMLElement {
    const section = el('section', 'finance-categories');
    const title = el('h3', 'finance-section-title');
    title.textContent = 'Where the money goes';
    section.append(title);
    if (view.categories.length === 0) {
      const empty = el('p', 'finance-categories-empty');
      empty.textContent = 'No income or expenses yet.';
      section.append(empty);
      return section;
    }
    const list = el('div', 'finance-category-list');
    const top = view.categories.slice(0, 10);
    for (const row of top) {
      const item = el('div', `finance-category-row ${row.kind}`);
      item.dataset.category = row.category;
      const label = el('span', 'finance-category-label');
      label.textContent = row.label;
      const amount = el('span', 'finance-category-amount');
      amount.textContent = `${row.kind === 'income' ? '+' : '-'}${formatMoney(row.amount)}`;
      item.append(label, amount);
      list.append(item);
    }
    section.append(list);
    if (view.categories.length > top.length) {
      const more = el('p', 'finance-categories-more');
      more.textContent = `+${view.categories.length - top.length} more categories in the report.`;
      section.append(more);
    }
    return section;
  }

  private renderDays(view: FinancePanelView): HTMLElement {
    const section = el('section', 'finance-days');
    const title = el('h3', 'finance-section-title');
    title.textContent = 'Recent days';
    section.append(title);
    if (view.days.length === 0) {
      const empty = el('p', 'finance-days-empty');
      empty.textContent = 'No days in this report range.';
      section.append(empty);
      return section;
    }
    const list = el('div', 'finance-day-list');
    const recent = view.days.slice(-8);
    for (const day of recent) {
      const row = el('div', 'finance-day-row');
      row.dataset.day = String(day.day);
      const dayLabel = el('span', 'finance-day-label');
      dayLabel.textContent = `Day ${day.day}`;
      const income = el('span', 'finance-day-income');
      income.textContent = `In ${formatMoney(day.income)}`;
      const expenses = el('span', 'finance-day-expenses');
      expenses.textContent = `Out ${formatMoney(day.expenses)}`;
      const profit = el('span', 'finance-day-profit');
      profit.textContent = `Profit ${formatSigned(day.profit)}`;
      const cash = el('span', 'finance-day-cash');
      cash.textContent = `Cash ${formatMoney(day.cash)}`;
      row.append(dayLabel, income, expenses, profit, cash);
      list.append(row);
    }
    section.append(list);
    return section;
  }
}

export function createFinancePanel(): FinancePanel {
  return new FinancePanel();
}
