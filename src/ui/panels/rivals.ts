import {
  LEADERBOARD_METRICS,
  LEADERBOARD_METRIC_LABELS,
  comparePlayer,
  type CompanyComparison,
  type ComparisonMetricRow,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardMetric,
  type RivalsMarketShareCargo,
} from '../../sim/rivals/leaderboard';

// RIV-005 rivals panel. Shows the rival leaderboard with one tab per metric (value,
// profit, cargo, contracts) and a player comparison with strengths, ties and gaps.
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
  day: number | null;
  marketShare: RivalsMarketShareCargo[];
}

export interface RivalsPanelUpdate {
  leaderboards: Record<LeaderboardMetric, Leaderboard>;
  activeMetric?: LeaderboardMetric;
  /** Live game day of the snapshot. Shown in the heading and used for refresh checks. */
  day?: number;
  /** Market share by cargo. Omitted keeps the RIV-005 five-block layout. */
  marketShare?: RivalsMarketShareCargo[];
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
  day: number | null,
  marketShare: RivalsMarketShareCargo[] | undefined,
): string {
  if (!boards) return '';
  const board = boards[metric];
  return JSON.stringify({
    metric,
    day,
    marketShare: marketShare?.map((cargo) => ({
      cargoId: cargo.cargoId,
      cargoName: cargo.cargoName,
      totalUnits: cargo.totalUnits,
      rows: cargo.rows.map((row) => ({
        companyId: row.companyId,
        companyName: row.companyName,
        player: row.isPlayer,
        units: row.units,
        share: row.share,
        sharePercent: row.sharePercent,
      })),
    })),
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
  });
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

function validateMarketShare(raw: unknown): RivalsMarketShareCargo[] {
  if (!Array.isArray(raw)) throw new TypeError('Rivals panel market share must be a list.');
  for (const cargo of raw) {
    if (!isRecord(cargo) || typeof cargo.cargoId !== 'string' || typeof cargo.cargoName !== 'string') {
      throw new TypeError('Rivals panel market share cargo is invalid.');
    }
    if (!Array.isArray(cargo.rows)) {
      throw new TypeError('Rivals panel market share cargo needs rows.');
    }
    for (const row of cargo.rows) {
      if (
        !isRecord(row) ||
        typeof row.companyId !== 'number' ||
        typeof row.companyName !== 'string' ||
        typeof row.units !== 'number' ||
        typeof row.sharePercent !== 'number'
      ) {
        throw new TypeError('Rivals panel market share row is invalid.');
      }
    }
  }
  return raw as RivalsMarketShareCargo[];
}

/** Percent with up to two decimals, for example "60.61%" or "50%". */
export function formatSharePercent(percent: number): string {
  const rounded = Math.round(percent * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(2)}%`;
}

/** One market share row: company name, delivered units and percent share. */
export function formatMarketShareLine(row: {
  companyName: string;
  units: number;
  sharePercent: number;
}): string {
  return `${row.companyName} — ${formatCount(row.units)} units (${formatSharePercent(row.sharePercent)})`;
}

export class RivalsPanel {
  readonly id = 'rivals';

  private readonly callbacks: RivalsPanelCallbacks;
  private root: HTMLElement | null = null;
  private leaderboards: Record<LeaderboardMetric, Leaderboard> | null = null;
  private activeMetric: LeaderboardMetric = 'value';
  private day: number | null = null;
  private marketShare: RivalsMarketShareCargo[] | undefined = undefined;
  private lastSignature = '';
  private renderCount = 0;
  private refreshCount = 0;
  private lastRefreshDay: number | null = null;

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
    if (update.day !== undefined) {
      if (typeof update.day !== 'number' || !Number.isFinite(update.day)) {
        throw new TypeError('Rivals panel day must be a finite number.');
      }
      const day = Math.floor(update.day);
      if (day !== this.lastRefreshDay) {
        this.lastRefreshDay = day;
        this.refreshCount += 1;
      }
      this.day = day;
    }
    if (update.marketShare !== undefined) {
      this.marketShare = validateMarketShare(update.marketShare);
    }
    this.leaderboards = boards;
    if (update.activeMetric !== undefined) this.activeMetric = update.activeMetric;
    this.render(false);
  }

  getView(): RivalsPanelView | null {
    if (!this.leaderboards) return null;
    return {
      leaderboards: this.leaderboards,
      comparison: this.getComparison(),
      activeMetric: this.activeMetric,
      day: this.day,
      marketShare: this.marketShare ?? [],
    };
  }

  getDay(): number | null {
    return this.day;
  }

  getMarketShare(): RivalsMarketShareCargo[] {
    return this.marketShare ?? [];
  }

  /** Number of update calls that carried a new game day. */
  getRefreshCount(): number {
    return this.refreshCount;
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
    const signature = boardSignature(
      boards,
      this.activeMetric,
      comparison,
      this.day,
      this.marketShare,
    );
    if (!force && signature === this.lastSignature) return;
    this.lastSignature = signature;

    root.replaceChildren();

    const header = el('div', 'rivals-heading');
    header.textContent = this.day === null ? 'Rivals' : `Rivals · Day ${this.day}`;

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

    if (this.marketShare !== undefined) {
      const marketSection = el('div', 'rivals-market-share');
      const marketHeading = el('div', 'rivals-market-heading');
      marketHeading.textContent = 'Market share by cargo';
      marketSection.append(marketHeading);
      if (this.marketShare.length === 0) {
        const empty = el('div', 'rivals-market-empty');
        empty.textContent = 'No cargo delivered yet.';
        marketSection.append(empty);
      }
      for (const cargo of this.marketShare) {
        const cargoBlock = el('div', 'rivals-market-cargo');
        cargoBlock.dataset.cargoId = cargo.cargoId;
        const cargoName = el('div', 'rivals-market-cargo-name');
        cargoName.textContent = cargo.cargoName;
        cargoBlock.append(cargoName);
        for (const row of cargo.rows) {
          const line = el(
            'div',
            `rivals-market-row${row.isPlayer ? ' is-player' : ''}`,
          );
          line.dataset.companyId = String(row.companyId);
          line.dataset.units = String(row.units);
          line.dataset.sharePercent = String(row.sharePercent);
          line.textContent = formatMarketShareLine(row);
          cargoBlock.append(line);
        }
        marketSection.append(cargoBlock);
      }
      root.append(marketSection);
    }
  }
}
