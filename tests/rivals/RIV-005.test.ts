import { describe, expect, test } from 'bun:test';

import {
  LEADERBOARD_METRICS,
  LEADERBOARD_METRIC_LABELS,
  allLeaderboards,
  comparePlayer,
  leadersOf,
  metricLabel,
  rankLeaderboard,
  type LeaderboardCompanyInput,
} from '../../src/sim/rivals/leaderboard';
import {
  RivalsPanel,
  formatComparisonLine,
  formatCount,
  formatLeaderboardEntry,
  formatLeaderboardValue,
  formatMetricLabel,
  formatMoney,
  formatRivalsSummary,
} from '../../src/ui/panels/rivals';

const COMPANIES: LeaderboardCompanyInput[] = [
  {
    id: 1,
    name: 'Player Co',
    isPlayer: true,
    cash: 40_000,
    debt: 5_000,
    infrastructure: 10_000,
    contractValue: 2_000,
    profit: 1_200,
    cargoDelivered: 500,
    contractsCompleted: 2,
  },
  {
    id: 2,
    name: 'Rival North',
    value: 60_000,
    profit: 1_200,
    cargoDelivered: 300,
    contractsCompleted: 5,
  },
  {
    id: 3,
    name: 'Rival South',
    value: 30_000,
    profit: -300,
    cargoDelivered: 800,
    contractsCompleted: 0,
  },
];

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) {
      listener({ target: this } as unknown as Event);
    }
  }
}

function withFakeDocument<T>(fn: (root: FakeElement, document: { createElement: (tag: string) => FakeElement }) => T): T {
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: fakeDocument,
  });
  try {
    return fn(new FakeElement('DIV'), fakeDocument);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete (globalThis as { document?: unknown }).document;
  }
}

describe('RIV-005 leaderboard and company comparison', () => {
  test('leaderboards rank companies by value, profit, cargo and contracts', () => {
    expect(LEADERBOARD_METRICS).toEqual(['value', 'profit', 'cargo', 'contracts']);
    expect(LEADERBOARD_METRIC_LABELS.value).toBe('Company value');

    const value = rankLeaderboard(COMPANIES, 'value');
    expect(value.metric).toBe('value');
    // Player value comes from ECO-003: 40000 cash + 10000 infra + 2000 contracts - 5000 debt.
    expect(value.entries.map((entry) => [entry.companyId, entry.value, entry.rank, entry.tied])).toEqual([
      [2, 60_000, 1, false],
      [1, 47_000, 2, false],
      [3, 30_000, 3, false],
    ]);
    expect(value.entries[1]!.cargoDelivered).toBe(500);
    expect(value.entries[1]!.contractsCompleted).toBe(2);
    expect(value.entries[1]!.isPlayer).toBe(true);

    const profit = rankLeaderboard(COMPANIES, 'profit');
    expect(profit.entries.map((entry) => [entry.companyId, entry.profit, entry.rank, entry.tied])).toEqual([
      [1, 1_200, 1, true],
      [2, 1_200, 1, true],
      [3, -300, 3, false],
    ]);
    expect(leadersOf(profit).map((entry) => entry.companyId)).toEqual([1, 2]);

    const cargo = rankLeaderboard(COMPANIES, 'cargo');
    expect(cargo.entries.map((entry) => [entry.companyId, entry.cargoDelivered, entry.rank])).toEqual([
      [3, 800, 1],
      [1, 500, 2],
      [2, 300, 3],
    ]);

    const contracts = rankLeaderboard(COMPANIES, 'contracts');
    expect(contracts.entries.map((entry) => [entry.companyId, entry.contractsCompleted, entry.rank])).toEqual([
      [2, 5, 1],
      [1, 2, 2],
      [3, 0, 3],
    ]);

    const boards = allLeaderboards(COMPANIES);
    expect(Object.keys(boards)).toEqual([...LEADERBOARD_METRICS]);
    for (const metric of LEADERBOARD_METRICS) {
      expect(boards[metric]).toEqual(rankLeaderboard(COMPANIES, metric));
      expect(metricLabel(metric)).toBe(LEADERBOARD_METRIC_LABELS[metric]);
    }
    expect(leadersOf(value).map((entry) => entry.companyId)).toEqual([2]);
    // Input is not changed.
    expect(COMPANIES[1]!.value).toBe(60_000);
  });

  test('ranking ties share a rank and tie order is deterministic by company id', () => {
    const tied = rankLeaderboard(
      [
        { id: 4, name: 'D', value: 100, profit: 0, cargoDelivered: 10, contractsCompleted: 1 },
        { id: 2, name: 'B', value: 100, profit: 0, cargoDelivered: 10, contractsCompleted: 1 },
        { id: 3, name: 'C', value: 100, profit: 0, cargoDelivered: 10, contractsCompleted: 1 },
        { id: 1, name: 'A', value: 50, profit: 0, cargoDelivered: 10, contractsCompleted: 1 },
      ],
      'cargo',
    );
    expect(tied.entries.map((entry) => [entry.companyId, entry.rank, entry.tied])).toEqual([
      [1, 1, true],
      [2, 1, true],
      [3, 1, true],
      [4, 1, true],
    ]);
    const valueBoard = rankLeaderboard(
      [
        { id: 4, name: 'D', value: 100, profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
        { id: 2, name: 'B', value: 100, profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
        { id: 3, name: 'C', value: 100, profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
        { id: 1, name: 'A', value: 50, profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
      ],
      'value',
    );
    expect(valueBoard.entries.map((entry) => [entry.companyId, entry.rank, entry.tied])).toEqual([
      [2, 1, true],
      [3, 1, true],
      [4, 1, true],
      [1, 4, false],
    ]);
    expect(leadersOf(valueBoard).map((entry) => entry.companyId)).toEqual([2, 3, 4]);
  });

  test('comparison shows player strengths, ties and gaps', () => {
    const valueBoard = rankLeaderboard(COMPANIES, 'value');
    const comparison = comparePlayer(valueBoard, 1);
    expect(comparison.playerCompanyId).toBe(1);
    expect(comparison.playerCompanyName).toBe('Player Co');
    expect(comparison.playerRank).toBe(2);
    expect(comparison.leaderCompanyId).toBe(2);
    expect(comparison.leaderCompanyName).toBe('Rival North');
    expect(comparison.strengths).toEqual([]);
    expect(comparison.ties.map((row) => row.metric)).toEqual(['profit']);
    expect(comparison.gaps.map((row) => row.metric)).toEqual(['value', 'cargo', 'contracts']);

    const valueGap = comparison.rows.find((row) => row.metric === 'value')!;
    expect(valueGap.player).toBe(47_000);
    expect(valueGap.best).toBe(60_000);
    expect(valueGap.bestCompanyId).toBe(2);
    expect(valueGap.bestCompanyName).toBe('Rival North');
    expect(valueGap.difference).toBe(-13_000);
    expect(valueGap.status).toBe('gap');
    expect(valueGap.playerRank).toBe(2);
    expect(valueGap.label).toBe('Company value');

    const profitTie = comparison.rows.find((row) => row.metric === 'profit')!;
    expect(profitTie.status).toBe('tied');
    expect(profitTie.difference).toBe(0);
    expect(profitTie.bestCompanyId).toBe(1);
    expect(profitTie.bestCompanyName).toBe('Player Co');
    expect(profitTie.playerRank).toBe(1);

    const cargoGap = comparison.rows.find((row) => row.metric === 'cargo')!;
    expect(cargoGap.bestCompanyId).toBe(3);
    expect(cargoGap.bestCompanyName).toBe('Rival South');
    expect(cargoGap.difference).toBe(-300);

    const contractsGap = comparison.rows.find((row) => row.metric === 'contracts')!;
    expect(contractsGap.best).toBe(5);
    expect(contractsGap.difference).toBe(-3);

    // When the player leads a metric it is a strength.
    const leading = rankLeaderboard(
      [
        ...COMPANIES.slice(0, 1).map((company) => ({ ...company, cargoDelivered: 900 })),
        ...COMPANIES.slice(1),
      ],
      'value',
    );
    const leadComparison = comparePlayer(leading, 1);
    expect(leadComparison.strengths.map((row) => row.metric)).toEqual(['cargo']);
    expect(leadComparison.strengths[0]!.player).toBe(900);
    expect(leadComparison.strengths[0]!.best).toBe(900);
    expect(leadComparison.strengths[0]!.difference).toBe(0);
    expect(leadComparison.gaps.map((row) => row.metric)).toEqual(['value', 'contracts']);

    // Explicit player id and fallback by isPlayer flag.
    const rivalView = comparePlayer(valueBoard, 2);
    expect(rivalView.playerCompanyName).toBe('Rival North');
    expect(rivalView.playerRank).toBe(1);
    expect(rivalView.leaderCompanyId).toBe(2);
    expect(rivalView.strengths.map((row) => row.metric)).toEqual(['value', 'contracts']);
    expect(rivalView.ties.map((row) => row.metric)).toEqual(['profit']);
    expect(rivalView.gaps.map((row) => row.metric)).toEqual(['cargo']);

    const noPlayerFlag = rankLeaderboard(
      COMPANIES.map((company) => ({ ...company, isPlayer: false })),
      'cargo',
    );
    expect(() => comparePlayer(noPlayerFlag, 99)).toThrow();
    const flagged = rankLeaderboard(
      [{ ...COMPANIES[0]!, id: 7, isPlayer: true }, COMPANIES[1]!],
      'value',
    );
    expect(comparePlayer(flagged).playerCompanyId).toBe(7);
  });

  test('leaderboard validation rejects bad companies and metrics', () => {
    expect(() => rankLeaderboard([], 'value')).toThrow();
    expect(() => rankLeaderboard(null as never, 'value')).toThrow();
    expect(() =>
      rankLeaderboard(
        [
          { id: 1, name: 'A', profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
          { id: 1, name: 'B', profit: 0, cargoDelivered: 0, contractsCompleted: 0 },
        ],
        'value',
      ),
    ).toThrow();
    expect(() =>
      rankLeaderboard([{ id: 0, name: 'A', profit: 0, cargoDelivered: 0, contractsCompleted: 0 }], 'value'),
    ).toThrow();
    expect(() =>
      rankLeaderboard([{ id: 1, name: 'A', profit: Number.NaN, cargoDelivered: 0, contractsCompleted: 0 }], 'value'),
    ).toThrow();
    expect(() =>
      rankLeaderboard([{ id: 1, name: 'A', profit: 0, cargoDelivered: -1, contractsCompleted: 0 }], 'value'),
    ).toThrow();
    expect(() =>
      rankLeaderboard([{ id: 1, name: 'A', profit: 0, cargoDelivered: 0, contractsCompleted: 1.5 }], 'value'),
    ).toThrow();
    expect(() => rankLeaderboard(COMPANIES, 'nope' as never)).toThrow();
    expect(() => metricLabel('nope' as never)).toThrow();
    expect(() => comparePlayer(null as never)).toThrow();
    expect(() => comparePlayer({ metric: 'value', entries: [] })).toThrow();
  });

  test('panel formats and renders the leaderboard and comparison', () => {
    const boards = allLeaderboards(COMPANIES);
    const comparison = comparePlayer(boards.value);

    expect(formatCount(12_345)).toBe('12,345');
    expect(formatMoney(1_234.5)).toBe('$1,234.50');
    expect(formatMoney(-300)).toBe('-$300');
    expect(formatMoney(0)).toBe('$0');
    expect(formatLeaderboardValue('value', 47_000)).toBe('$47,000');
    expect(formatLeaderboardValue('profit', -300)).toBe('-$300');
    expect(formatLeaderboardValue('cargo', 500)).toBe('500 units');
    expect(formatLeaderboardValue('contracts', 2)).toBe('2 contracts');
    expect(() => formatLeaderboardValue('nope' as never, 1)).toThrow();
    expect(formatMetricLabel('value')).toBe('Company value');
    expect(formatMetricLabel('cargo')).toBe('Cargo delivered');
    expect(formatLeaderboardEntry(boards.value.entries[0]!, 'value')).toBe('1. Rival North — $60,000');
    expect(formatLeaderboardEntry(boards.profit.entries[0]!, 'profit')).toBe('1T. Player Co — $1,200');
    expect(formatComparisonLine(comparison.rows[0]!)).toBe('Gap · Company value: $13,000 behind Rival North');
    expect(formatComparisonLine(comparison.rows[1]!)).toBe('Tied best · Profit: $1,200');
    expect(formatComparisonLine(comparison.gaps[1]!)).toBe('Gap · Cargo delivered: 300 units behind Rival South');
    expect(formatRivalsSummary(comparison)).toBe('Player Co · Rank #2 · 0 strengths · 1 tie · 3 gaps');

    const selected: number[] = [];
    const metricChanges: string[] = [];
    const panel = new RivalsPanel({
      onSelectCompany: (companyId) => selected.push(companyId),
      onMetricChange: (metric) => metricChanges.push(metric),
    });
    expect(panel.id).toBe('rivals');
    expect(panel.getView()).toBeNull();
    expect(() => panel.getComparison()).toThrow();
    expect(() => panel.update(null as never)).toThrow();
    expect(() => panel.update({ leaderboards: null } as never)).toThrow();
    expect(() => panel.update({ leaderboards: { value: boards.value } } as never)).toThrow();
    expect(() => panel.update({ leaderboards: boards, activeMetric: 'nope' as never })).toThrow();
    expect(() => panel.mount(null as never)).toThrow();

    withFakeDocument((root) => {
      panel.update({ leaderboards: boards });
      panel.mount(root as unknown as HTMLElement);
      expect(panel.getActiveMetric()).toBe('value');
      expect(panel.getView()?.activeMetric).toBe('value');
      expect(panel.getView()?.comparison.playerRank).toBe(2);
      expect(root.children).toHaveLength(5);
      expect(root.children[0]!.className).toBe('rivals-heading');
      expect(root.children[0]!.textContent).toBe('Rivals');
      expect(root.children[1]!.className).toBe('rivals-summary');
      expect(root.children[1]!.textContent).toBe(formatRivalsSummary(comparison));

      const metricBar = root.children[2]!;
      expect(metricBar.className).toBe('rivals-metrics');
      expect(metricBar.children.map((button) => button.dataset.metric)).toEqual([
        'value',
        'profit',
        'cargo',
        'contracts',
      ]);
      expect(metricBar.children[0]!.className).toContain('active');
      expect(metricBar.children[0]!.textContent).toBe('Company value');

      const board = root.children[3]!;
      expect(board.className).toBe('rivals-leaderboard');
      expect(board.children.map((row) => row.dataset.companyId)).toEqual(['2', '1', '3']);
      expect(board.children[1]!.className).toContain('is-player');
      expect(board.children[0]!.dataset.rank).toBe('1');
      expect(board.children[1]!.textContent).toBe('2. Player Co — $47,000');
      board.children[1]!.click();
      expect(selected).toEqual([1]);

      const comparisonEl = root.children[4]!;
      expect(comparisonEl.className).toBe('rivals-comparison');
      expect(comparisonEl.children.map((row) => row.dataset.status)).toEqual([
        'gap',
        'tied',
        'gap',
        'gap',
      ]);
      expect(comparisonEl.children[1]!.textContent).toBe('Tied best · Profit: $1,200');

      // Switching metric rebuilds the board and emits the callback.
      expect(panel.setMetric('profit')).toBe(true);
      expect(metricChanges).toEqual(['profit']);
      expect(panel.setMetric('profit')).toBe(false);
      expect(panel.getActiveMetric()).toBe('profit');
      const profitBoard = root.children[3]!;
      expect(profitBoard.children.map((row) => row.dataset.companyId)).toEqual(['1', '2', '3']);
      expect(profitBoard.children[0]!.dataset.tied).toBe('true');
      expect(profitBoard.children[0]!.className).toContain('is-tied');
      expect(root.children[2]!.children[1]!.className).toContain('active');
      expect(panel.getComparison().playerRank).toBe(1);

      // Clicking a metric button switches the board too.
      root.children[2]!.children[2]!.click();
      expect(panel.getActiveMetric()).toBe('cargo');
      expect(metricChanges).toEqual(['profit', 'cargo']);

      // The same data does not rebuild the DOM twice.
      const boardBefore = root.children[3];
      panel.update({ leaderboards: allLeaderboards(COMPANIES) });
      expect(root.children[3]).toBe(boardBefore);

      panel.unmount();
      expect(root.children).toHaveLength(0);
    });
  });
});
