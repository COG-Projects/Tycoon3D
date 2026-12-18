import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { recordDeliveryIncome, recordRunningCost } from '../../src/sim/economy/ledger';
import { borrowLoan } from '../../src/sim/economy/loans';
import { buildGameReports } from '../../src/sim/economy/reports';
import { addVehicle } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import {
  FinancePanel,
  buildFinancePanelView,
  createFinancePanel,
} from '../../src/ui/panels/financePanel';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

class FakeClassList {
  constructor(private readonly el: FakeElement) {}
  private tokens(): string[] {
    return this.el.className.split(/\s+/).filter(Boolean);
  }
  add(...names: string[]): void {
    const tokens = this.tokens();
    for (const name of names) if (!tokens.includes(name)) tokens.push(name);
    this.el.className = [...new Set(tokens)].join(' ');
  }
  remove(...names: string[]): void {
    this.el.className = this.tokens().filter((name) => !names.includes(name)).join(' ');
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.contains(name) : !!force;
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class FakeElement {
  parent: FakeElement | null = null;
  className = '';
  textContent = '';
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  title = '';
  type = '';
  children: FakeElement[] = [];
  listeners: Array<{ type: string; fn: (event: unknown) => void }> = [];
  readonly classList = new FakeClassList(this);

  constructor(readonly tagName: string) {}

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.push({ type, fn });
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners = this.listeners.filter((listener) => listener.type !== type || listener.fn !== fn);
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

function setupSim(): Simulation {
  const sim = Simulation.newGame(31);
  sim.state.money = 10_000;
  sim.state.nextId = Math.max(sim.state.nextId, 100);
  return sim;
}

function setupFinance(): Simulation {
  const sim = setupSim();
  const borrowed = borrowLoan(sim.state, { amount: 1000 });
  expect(borrowed.ok).toBe(true);
  sim.state.day = 0;
  recordDeliveryIncome(sim.state, { amount: 1500, refId: 1 });
  sim.state.day = 1;
  recordRunningCost(sim.state, { amount: 400, refId: 1 });
  sim.state.day = 2;
  recordDeliveryIncome(sim.state, { amount: 900, refId: 1 });
  sim.state.day = 2;
  recordRunningCost(sim.state, { amount: 100, refId: 1 });
  addVehicle(
    sim.fleet,
    { name: 'Finance Truck', transport: 'truck', typeId: 'small_truck', routeId: null, tile: { x: 0, y: 0 } },
    () => sim.state.nextId++,
  );
  return sim;
}

describe('UI-007 finance view data', () => {
  test('builds summary, company value inputs and graphs from report data', () => {
    const sim = setupFinance();
    const view = buildFinancePanelView({
      state: sim.state,
      infrastructureValue: 5000,
      contractValue: 750,
    });
    const reports = buildGameReports(sim.state, { currentDay: sim.state.day });
    expect(view.reports.totals).toEqual(reports.totals);
    expect(view.summary.cash).toBe(sim.state.money);
    expect(view.summary.debt).toBe(1000);
    expect(view.summary.income).toBe(reports.totals.income);
    expect(view.summary.expenses).toBe(reports.totals.expenses);
    expect(view.summary.profit).toBe(reports.totals.profit);
    expect(view.summary.activeLoans).toBe(1);
    expect(view.summary.reportDays).toBe(3);
    expect(view.fromDay).toBe(0);
    expect(view.toDay).toBe(2);

    // Company value inputs include cash, resale, infrastructure, contracts, debt and total.
    const byKey = new Map(view.valueInputs.map((row) => [row.key, row]));
    expect(view.valueInputs.map((row) => row.key)).toEqual([
      'cash',
      'resale',
      'infrastructure',
      'contracts',
      'debt',
      'total',
    ]);
    expect(byKey.get('cash')?.amount).toBe(sim.state.money);
    expect(byKey.get('resale')?.amount).toBeGreaterThan(0);
    expect(byKey.get('infrastructure')?.amount).toBe(5000);
    expect(byKey.get('contracts')?.amount).toBe(750);
    expect(byKey.get('debt')?.amount).toBe(-1000);
    const expectedTotal =
      sim.state.money +
      (byKey.get('resale')?.amount ?? 0) +
      5000 +
      750 -
      1000;
    expect(byKey.get('total')?.amount).toBe(expectedTotal);
    expect(view.summary.companyValue).toBe(expectedTotal);

    // Graphs use report data: three days, income/expenses/profit and cash values match.
    const profit = view.charts.find((chart) => chart.id === 'profit');
    const cash = view.charts.find((chart) => chart.id === 'cash');
    expect(profit).toBeDefined();
    expect(cash).toBeDefined();
    expect(profit?.points.length).toBe(3);
    expect(profit?.points.map((point) => point.label)).toEqual(['Day 0', 'Day 1', 'Day 2']);
    const incomeSum = (profit?.points ?? []).reduce((sum, point) => sum + point.income, 0);
    const expenseSum = (profit?.points ?? []).reduce((sum, point) => sum + point.expenses, 0);
    const profitSum = (profit?.points ?? []).reduce((sum, point) => sum + point.profit, 0);
    expect(incomeSum).toBeCloseTo(reports.totals.income, 2);
    expect(expenseSum).toBeCloseTo(reports.totals.expenses, 2);
    expect(profitSum).toBeCloseTo(reports.totals.profit, 2);
    expect(profit?.summary).toContain('Income');
    expect(profit?.summary).toContain('Profit');
    expect(cash?.points[cash.points.length - 1]?.cash).toBeCloseTo(reports.closingCash, 2);
    expect(cash?.summary).toContain('Closing cash');
    expect(profit?.maxAbs).toBeGreaterThan(0);
    expect(cash?.min).toBeLessThanOrEqual(cash?.max ?? 0);
  });

  test('downsamples long report ranges while keeping totals readable', () => {
    const sim = setupSim();
    sim.state.money = 50_000;
    sim.state.nextId = Math.max(sim.state.nextId, 100);
    for (let day = 0; day < 60; day++) {
      sim.state.day = day;
      recordDeliveryIncome(sim.state, { amount: 100 + day, refId: 1 });
      if (day % 2 === 0) recordRunningCost(sim.state, { amount: 30, refId: 1 });
    }
    const reports = buildGameReports(sim.state, { currentDay: sim.state.day });
    const view = buildFinancePanelView({ state: sim.state, maxChartPoints: 8 });
    const profit = view.charts.find((chart) => chart.id === 'profit');
    expect(profit).toBeDefined();
    expect(profit?.points.length).toBeLessThanOrEqual(8);
    expect(profit?.points.length).toBeGreaterThan(1);
    expect(profit?.points[0]?.label).toContain('Days');
    const incomeSum = (profit?.points ?? []).reduce((sum, point) => sum + point.income, 0);
    const expenseSum = (profit?.points ?? []).reduce((sum, point) => sum + point.expenses, 0);
    const profitSum = (profit?.points ?? []).reduce((sum, point) => sum + point.profit, 0);
    expect(incomeSum).toBeCloseTo(reports.totals.income, 2);
    expect(expenseSum).toBeCloseTo(reports.totals.expenses, 2);
    expect(profitSum).toBeCloseTo(reports.totals.profit, 2);
    const cash = view.charts.find((chart) => chart.id === 'cash');
    expect(cash?.points[cash.points.length - 1]?.cash).toBeCloseTo(reports.closingCash, 2);
    // Labels stay short: each point covers a day range, not 60 separate bars.
    expect(profit?.points.every((point) => point.label.length <= 24)).toBe(true);
  });

  test('handles empty periods with zero data and empty chart messages', () => {
    const sim = setupSim();
    sim.state.day = 0;
    const view = buildFinancePanelView({
      state: sim.state,
      options: { fromDay: 3, toDay: 5, includeEmptyDays: false },
    });
    expect(view.summary.income).toBe(0);
    expect(view.summary.expenses).toBe(0);
    expect(view.summary.profit).toBe(0);
    expect(view.summary.debt).toBe(0);
    expect(view.reports.days.length).toBe(0);
    expect(view.days.length).toBe(0);
    expect(view.categories.length).toBe(0);
    for (const chart of view.charts) {
      expect(chart.points.length).toBe(0);
      expect(chart.summary).toContain('No report data');
    }
  });
});

describe('UI-007 finance panel DOM', () => {
  test('renders cash, debt, income, expenses, profit, company value inputs and readable graphs', () => {
    const sim = setupFinance();
    const panel = createFinancePanel();
    expect(panel).toBeInstanceOf(FinancePanel);
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    expect(allText(root)).toContain('Finance data is not ready yet');

    panel.update({
      state: sim.state,
      infrastructureValue: 5000,
      contractValue: 750,
    });
    const view = panel.getView();
    expect(view).not.toBeNull();
    const text = allText(root);
    expect(text).toContain('Finance');
    expect(text).toContain('Days 0–2');

    const stats = nodes(root, (el) => el.classList.contains('finance-stat'));
    const metricText = new Map(stats.map((el) => [el.dataset.metric, allText(el)]));
    for (const [metric, label] of [
      ['cash', 'Cash'],
      ['debt', 'Debt'],
      ['income', 'Income'],
      ['expenses', 'Expenses'],
      ['profit', 'Profit'],
      ['company-value', 'Company value'],
    ] as const) {
      expect(metricText.get(metric)).toContain(label);
      expect(metricText.get(metric)).toContain('$');
    }
    expect(metricText.get('debt')).toContain('$1,000');
    expect(metricText.get('company-value')).toContain(
      Math.round(view?.summary.companyValue ?? 0).toLocaleString('en-US'),
    );

    const valueInputs = nodes(root, (el) => el.classList.contains('finance-value-input'));
    expect(valueInputs.map((el) => el.dataset.input)).toEqual([
      'cash',
      'resale',
      'infrastructure',
      'contracts',
      'debt',
      'total',
    ]);
    const totalRow = valueInputs.find((el) => el.dataset.input === 'total');
    expect(allText(totalRow as FakeElement)).toContain('Company value');
    expect(allText(root)).toContain('Company value inputs');

    // Company value inputs visible in text: infrastructure and contracts included.
    expect(text).toContain('Infrastructure');
    expect(text).toContain('Contracts');
    expect(text).toContain('Vehicle resale');

    const charts = nodes(root, (el) => el.classList.contains('finance-chart'));
    expect(charts.map((el) => el.dataset.chart)).toEqual(['profit', 'cash']);
    for (const chartEl of charts) {
      expect(chartEl.getAttribute('role')).toBe('img');
      const aria = chartEl.getAttribute('aria-label') ?? '';
      expect(aria.length).toBeGreaterThan(20);
      expect(aria).toContain('Days 0–2');
      const points = nodes(chartEl, (el) => el.classList.contains('finance-chart-point'));
      expect(points.length).toBe(3);
      for (const point of points) {
        expect(point.dataset.label).toBeTruthy();
        expect(point.getAttribute('aria-label')).toContain('$');
        const bars = nodes(point, (el) => el.classList.contains('finance-bar'));
        expect(bars.length).toBe(chartEl.dataset.chart === 'profit' ? 3 : 1);
        for (const bar of bars) {
          expect(bar.style.height).toMatch(/%$/);
          const pct = Number.parseFloat(bar.style.height);
          expect(pct).toBeGreaterThanOrEqual(0);
          expect(pct).toBeLessThanOrEqual(100);
          expect(bar.title).toContain('$');
          expect(bar.getAttribute('aria-label')).toContain('$');
        }
      }
    }

    const profitChart = charts[0] as FakeElement;
    const summary = nodes(profitChart, (el) => el.classList.contains('finance-chart-summary'))[0];
    expect(summary?.textContent).toContain('Profit');
    expect(allText(root)).toContain('Where the money goes');
    const categoryRows = nodes(root, (el) => el.classList.contains('finance-category-row'));
    expect(categoryRows.length).toBeGreaterThan(0);
    expect(allText(root)).toContain('Recent days');
    const dayRows = nodes(root, (el) => el.classList.contains('finance-day-row'));
    expect(dayRows.length).toBe(3);
  });

  test('updates live and shows empty report messages without crashing', () => {
    const sim = setupSim();
    const panel = createFinancePanel();
    const root = fakeEl();
    panel.mount(root as unknown as HTMLElement);
    panel.update({ state: sim.state });
    expect(panel.getView()?.summary.cash).toBe(sim.state.money);
    expect(nodes(root, (el) => el.classList.contains('finance-chart-empty')).length).toBe(0);

    sim.state.money += 2500;
    panel.update({ state: sim.state });
    expect(panel.getView()?.summary.cash).toBe(sim.state.money);
    expect(allText(root)).toContain((Math.round(sim.state.money)).toLocaleString('en-US'));

    panel.update({
      state: sim.state,
      options: { fromDay: 4, toDay: 6, includeEmptyDays: false },
    });
    const empties = nodes(root, (el) => el.classList.contains('finance-chart-empty'));
    expect(empties.length).toBe(2);
    expect(allText(root)).toContain('No days in this report range');
    expect(allText(root)).toContain('No income or expenses yet');
    expect(panel.getView()?.summary.reportDays).toBe(0);

    panel.unmount();
    expect(root.children.length).toBe(0);
  });

  test('financePanel module stays UI-only and does not import Three.js', () => {
    const src = read('../../src/ui/panels/financePanel.ts');
    expect(src).not.toContain('three');
    expect(src).toContain('buildGameReports');
    expect(src).toContain('reportsToGraph');
    expect(src).toContain('companyValueBreakdown');
    expect(src).toContain('getLoanTotals');
  });
});
