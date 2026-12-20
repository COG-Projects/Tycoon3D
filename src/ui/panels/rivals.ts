import {
  LEADERBOARD_METRICS,
  LEADERBOARD_METRIC_LABELS,
  comparePlayer,
  type CompanyComparison,
  type ComparisonMetricRow,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardMetric,
} from '../../sim/rivals/leaderboard';
import {
  marketCargoName,
  type MarketCargoTotalRow,
  type RivalMarketView,
} from '../../sim/rivals/market';

// RIV-005 rivals panel. Shows the rival leaderboard with one tab per metric (value,
// profit, cargo, contracts) and a player comparison with strengths, ties and gaps.
// RIV-015 adds the live market share by cargo section when the caller passes market data.
// Plain TypeScript and DOM APIs only, no Three.js. The panel only reads the leaderboard
// data and calls optional callbacks; it never changes simulation state.

export interface RivalsPanelCallbacks {
  onSelectCompany?: (companyId: number) => void;
  onMetricChange?: (metric: LeaderboardMetric) => void;
}

export interface RivalsPanelView {
  leaderboards: Record<LeaderboardMetric, Leaderboard>;
  comparison: CompanyComparison;
  activeMetric: LeaderboardMetric;
  market: RivalMarketView | null;
}

export interface RivalsPanelUpdate {
  leaderboards: Record<LeaderboardMetric, Leaderboard>;
  activeMetric?: LeaderboardMetric;
  /** Live market share view. Omit or pass null to hide the market share section. */
  market?: RivalMarketView | null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMetric(value: unknown): value is LeaderboardMetric {
  return typeof value === 'string' && (LEADERBOARD_METRICS as readonly string[]).includes(value);
}

function withCommas(text: string): string {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Format a whole number with comma thousands separators. */
export function formatCount(value: number): string {
  return withCommas(String(Math.trunc(value)));
}

/** Format dollars with a sign, thousands separators and up to two decimals. */
export function formatMoney(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const sign = rounded < 0 ? '-' : '';
  const fixed = Math.abs(rounded).toFixed(2);
  const [whole = '0', fraction = '00'] = fixed.split('.');
  const wholeText = withCommas(whole);
  return fraction === '00' ? `${sign}$${wholeText}` : `${sign}$${wholeText}.${fraction}`;
}

/** Readable value of one metric for display. */
export function formatLeaderboardValue(metric: LeaderboardMetric, value: number): string {
  switch (metric) {
    case 'value':
      return formatMoney(value);
    case 'profit':
      return formatMoney(value);
    case 'cargo':
      return `${formatCount(value)} units`;
    case 'contracts':
      return `${formatCount(value)} contracts`;
    default:
      throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
  }
}

/** Short metric tab label, for example "Value" or "Cargo". */
export function formatMetricLabel(metric: LeaderboardMetric): string {
  if (!isMetric(metric)) throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
  return LEADERBOARD_METRIC_LABELS[metric];
}

/** Share percent label, for example "50%" or "33.33%". */
export function formatSharePercent(percent: number): string {
  const rounded = Math.round((Number.isFinite(percent) ? percent : 0) * 100) / 100;
  return `${rounded}%`;
}

/** One leaderboard row: rank, tie mark, company name and the metric value. */
export function formatLeaderboardEntry(entry: LeaderboardEntry, metric: LeaderboardMetric): string {
  const value =
    metric === 'value'
      ? entry.value
      : metric === 'profit'
        ? entry.profit
        : metric === 'cargo'
          ? entry.cargoDelivered
          : entry.contractsCompleted;
  return `${entry.rank}${entry.tied ? 'T' : ''}. ${entry.companyName} — ${formatLeaderboardValue(metric, value)}`;
}

/** One comparison row: strength, tied best or gap behind the best company. */
export function formatComparisonLine(row: ComparisonMetricRow): string {
  if (row.status === 'strength') {
    return `Strength · ${row.label}: ${formatLeaderboardValue(row.metric, row.player)}`;
  }
  if (row.status === 'tied') {
    return `Tied best · ${row.label}: ${formatLeaderboardValue(row.metric, row.player)}`;
  }
  return `Gap · ${row.label}: ${formatLeaderboardValue(row.metric, Math.abs(row.difference))} behind ${row.bestCompanyName}`;
}

/** One-line summary of the player's comparison. */
export function formatRivalsSummary(comparison: CompanyComparison): string {
  const strengthWord = comparison.strengths.length === 1 ? 'strength' : 'strengths';
  const tieWord = comparison.ties.length === 1 ? 'tie' : 'ties';
  const gapWord = comparison.gaps.length === 1 ? 'gap' : 'gaps';
  return `${comparison.playerCompanyName} · Rank #${comparison.playerRank} · ${comparison.strengths.length} ${strengthWord} · ${comparison.ties.length} ${tieWord} · ${comparison.gaps.length} ${gapWord}`;
}

function boardSignature(
  boards: RivalsPanelUpdate['leaderboards'] | null,
  metric: LeaderboardMetric,
  comparison: CompanyComparison,
  market: RivalMarketView | null,
): string {
  if (!boards) return '';
  const board = boards[metric];
  return JSON.stringify({
    metric,
    entries: board.entries.map((entry) => ({
      rank: entry.rank,
      tied: entry.tied,
      id: entry.companyId,
      name: entry.companyName,
      player: entry.isPlayer,
      value: entry.value,
      profit: entry.profit,
      cargo: entry.cargoDelivered,
      contracts: entry.contractsCompleted,
    })),
    comparison: comparison.rows.map((row) => ({
      metric: row.metric,
      status: row.status,
      player: row.player,
      best: row.best,
      diff: row.difference,
      bestCompany: row.bestCompanyId,
    })),
    summary: formatRivalsSummary(comparison),
    market: market
      ? market.cargoTotals.map((row) => ({
          cargo: row.cargoId,
          company: row.companyId,
          name: row.companyName,
          units: row.units,
          share: row.sharePercent,
        }))
      : null,
  });
}

function validateMarket(market: unknown): RivalMarketView | null {
  if (market === undefined || market === null) return null;
  if (!isRecord(market)) throw new TypeError('Rivals panel market share is invalid.');
  if (!Array.isArray(market.cargoTotals)) {
    throw new TypeError('Rivals panel market share needs cargo totals.');
  }
  for (const row of market.cargoTotals) {
    if (
      !isRecord(row) ||
      typeof row.cargoId !== 'string' ||
      typeof row.companyName !== 'string' ||
      typeof row.units !== 'number' ||
      typeof row.sharePercent !== 'number'
    ) {
      throw new TypeError('Rivals panel market share row is invalid.');
    }
  }
  return market as unknown as RivalMarketView;
}

function validateLeaderboards(boards: unknown): Record<LeaderboardMetric, Leaderboard> {
  if (!isRecord(boards)) throw new TypeError('Rivals panel needs leaderboards.');
  for (const metric of LEADERBOARD_METRICS) {
    const board = boards[metric];
    if (!isRecord(board) || board.metric !== metric || !Array.isArray(board.entries) || board.entries.length === 0) {
      throw new TypeError(`Rivals panel leaderboard ${metric} is missing or empty.`);
    }
    for (const entry of board.entries) {
      if (!isRecord(entry) || typeof entry.companyId !== 'number' || typeof entry.companyName !== 'string') {
        throw new TypeError('Rivals panel leaderboard entry is invalid.');
      }
    }
  }
  return boards as Record<LeaderboardMetric, Leaderboard>;
}

export class RivalsPanel {
  readonly id = 'rivals';

  private readonly callbacks: RivalsPanelCallbacks;
  private root: HTMLElement | null = null;
  private leaderboards: Record<LeaderboardMetric, Leaderboard> | null = null;
  private market: RivalMarketView | null = null;
  private activeMetric: LeaderboardMetric = 'value';
  private lastSignature = '';
  private renderCount = 0;

  constructor(callbacks: RivalsPanelCallbacks = {}) {
    this.callbacks = { ...callbacks };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Rivals panel needs a root element.');
    }
    if (this.root === root) {
      this.render(true);
      return;
    }
    if (this.root) this.detach();
    this.root = root;
    this.lastSignature = '';
    this.render(true);
  }

  unmount(): void {
    if (this.root) this.detach();
    this.root = null;
  }

  private detach(): void {
    if (!this.root) return;
    this.root.replaceChildren();
  }

  update(update: RivalsPanelUpdate): void {
    if (!isRecord(update)) throw new TypeError('Rivals panel needs an update object.');
    const boards = validateLeaderboards(update.leaderboards);
    if (update.activeMetric !== undefined && !isMetric(update.activeMetric)) {
      throw new TypeError(`Unknown leaderboard metric: ${String(update.activeMetric)}.`);
    }
    const market = validateMarket(update.market);
    this.leaderboards = boards;
    this.market = market;
    if (update.activeMetric !== undefined) this.activeMetric = update.activeMetric;
    this.render(false);
  }

  getView(): RivalsPanelView | null {
    if (!this.leaderboards) return null;
    return {
      leaderboards: this.leaderboards,
      comparison: this.getComparison(),
      activeMetric: this.activeMetric,
      market: this.market,
    };
  }

  getComparison(): CompanyComparison {
    const boards = this.leaderboards;
    if (!boards) throw new Error('Rivals panel has no leaderboard data.');
    return comparePlayer(boards[this.activeMetric]);
  }

  getActiveMetric(): LeaderboardMetric {
    return this.activeMetric;
  }

  getRenderCount(): number {
    return this.renderCount;
  }

  setMetric(metric: LeaderboardMetric): boolean {
    if (!isMetric(metric)) throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
    if (metric === this.activeMetric) return false;
    this.activeMetric = metric;
    this.render(true);
    this.callbacks.onMetricChange?.(metric);
    return true;
  }

  private render(force: boolean): void {
    this.renderCount += 1;
    const root = this.root;
    const boards = this.leaderboards;
    if (!root || !boards) return;
    const board = boards[this.activeMetric];
    const comparison = comparePlayer(board);
    const signature = boardSignature(boards, this.activeMetric, comparison, this.market);
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;

    root.replaceChildren();

    const header = el('div', 'rivals-heading');
    header.textContent = 'Rivals';

    const summary = el('div', 'rivals-summary');
    summary.textContent = formatRivalsSummary(comparison);

    const metricsBar = el('div', 'rivals-metrics');
    for (const metric of LEADERBOARD_METRICS) {
      const button = el('button', `rivals-metric-btn${metric === this.activeMetric ? ' active' : ''}`);
      button.type = 'button';
      button.dataset.metric = metric;
      button.textContent = formatMetricLabel(metric);
      button.addEventListener('click', () => this.setMetric(metric));
      metricsBar.append(button);
    }

    const leaderboard = el('div', 'rivals-leaderboard');
    for (const entry of board.entries) {
      const row = el(
        'div',
        `rivals-row${entry.isPlayer ? ' is-player' : ''}${entry.tied ? ' is-tied' : ''}`,
      );
      row.dataset.companyId = String(entry.companyId);
      row.dataset.rank = String(entry.rank);
      row.dataset.tied = entry.tied ? 'true' : 'false';
      row.textContent = formatLeaderboardEntry(entry, this.activeMetric);
      row.addEventListener('click', () => this.callbacks.onSelectCompany?.(entry.companyId));
      leaderboard.append(row);
    }

    const comparisonEl = el('div', 'rivals-comparison');
    for (const row of comparison.rows) {
      const line = el('div', `comparison-row status-${row.status}`);
      line.dataset.metric = row.metric;
      line.dataset.status = row.status;
      line.textContent = formatComparisonLine(row);
      comparisonEl.append(line);
    }

    root.append(header, summary, metricsBar, leaderboard, comparisonEl);
    if (this.market) root.append(this.renderMarket(this.market));
  }

  private renderMarket(market: RivalMarketView): HTMLElement {
    const section = el('section', 'rivals-market');
    const title = el('h3', 'rivals-market-title');
    title.textContent = 'Market share by cargo';
    section.append(title);
    if (market.cargoTotals.length === 0) {
      const empty = el('p', 'rivals-market-empty');
      empty.textContent = 'No cargo deliveries yet.';
      section.append(empty);
      return section;
    }
    const groups = new Map<string, MarketCargoTotalRow[]>();
    for (const row of market.cargoTotals) {
      const rows = groups.get(row.cargoId);
      if (rows) rows.push(row);
      else groups.set(row.cargoId, [row]);
    }
    const list = el('div', 'rivals-market-list');
    for (const [cargoId, rows] of groups) {
      const rowEl = el('div', 'rivals-market-row');
      rowEl.dataset.cargo = cargoId;
      const cargo = el('span', 'rivals-market-cargo');
      cargo.textContent = marketCargoName(cargoId);
      const shares = el('span', 'rivals-market-shares');
      shares.textContent = rows
        .map(
          (row) =>
            `${row.companyName} ${formatSharePercent(row.sharePercent)} (${formatCount(row.units)} units)`,
        )
        .join(' · ');
      rowEl.append(cargo, shares);
      list.append(rowEl);
    }
    section.append(list);
    return section;
  }
}

export function createRivalsPanel(callbacks: RivalsPanelCallbacks = {}): RivalsPanel {
  return new RivalsPanel(callbacks);
}
