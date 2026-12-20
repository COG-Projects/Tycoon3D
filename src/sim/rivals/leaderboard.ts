// Rival leaderboard and company comparison (RIV-005). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// A leaderboard ranks companies by one metric:
// - value: ECO-003 company value (cash + resale + infrastructure + contracts - debt);
// - profit: net profit in dollars;
// - cargo: cargo units delivered;
// - contracts: completed contracts.
//
// Entries are sorted by the metric from high to low. Equal metric values share the same
// rank (for example 1, 1, 3) and are marked tied; equal entries are ordered by company id
// so the board is deterministic. A comparison shows the player's strengths (metrics where
// the player is strictly best), ties for best and gaps (metrics where another company is
// ahead, with the best company and the difference).

import {
  companyValueBreakdown,
  type CompanyValueInput,
} from '../economy/companyValue';
import { ledgerTotals } from '../economy/ledger';
import { getTotalDebt } from '../economy/loans';
import type { GameState, LedgerEntry } from '../types';
import {
  marketCargoName,
  marketShareView,
  type MarketCargoTotalRow,
  type RivalMarketState,
} from './market';

export const LEADERBOARD_METRICS = ['value', 'profit', 'cargo', 'contracts'] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

export const LEADERBOARD_METRIC_LABELS: Readonly<Record<LeaderboardMetric, string>> = Object.freeze({
  value: 'Company value',
  profit: 'Profit',
  cargo: 'Cargo delivered',
  contracts: 'Contracts completed',
});

export interface LeaderboardCompanyInput {
  id: number;
  name: string;
  isPlayer?: boolean;
  /** Explicit company value. When omitted, ECO-003 computes it from the fields below. */
  value?: number;
  cash?: number;
  debt?: number;
  vehicles?: CompanyValueInput['vehicles'];
  infrastructure?: CompanyValueInput['infrastructure'];
  contractValue?: number;
  /** Net profit in dollars. Negative is a loss. */
  profit: number;
  /** Whole cargo units delivered, zero or more. */
  cargoDelivered: number;
  /** Whole completed contracts, zero or more. */
  contractsCompleted: number;
}

export interface LeaderboardEntry {
  rank: number;
  /** True when another entry has the same metric value and rank. */
  tied: boolean;
  companyId: number;
  companyName: string;
  isPlayer: boolean;
  value: number;
  profit: number;
  cargoDelivered: number;
  contractsCompleted: number;
}

export interface Leaderboard {
  metric: LeaderboardMetric;
  entries: LeaderboardEntry[];
}

export type ComparisonStatus = 'strength' | 'tied' | 'gap';

export interface ComparisonMetricRow {
  metric: LeaderboardMetric;
  label: string;
  player: number;
  best: number;
  bestCompanyId: number;
  bestCompanyName: string;
  /** Player value minus best value (zero or negative). */
  difference: number;
  status: ComparisonStatus;
  playerRank: number;
}

export interface CompanyComparison {
  metric: LeaderboardMetric;
  playerCompanyId: number;
  playerCompanyName: string;
  playerRank: number;
  leaderCompanyId: number;
  leaderCompanyName: string;
  /** Metrics where the player is strictly best. */
  strengths: ComparisonMetricRow[];
  /** Metrics where the player shares the best value. */
  ties: ComparisonMetricRow[];
  /** Metrics where another company is ahead of the player. */
  gaps: ComparisonMetricRow[];
  rows: ComparisonMetricRow[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isMetric(value: unknown): value is LeaderboardMetric {
  return typeof value === 'string' && (LEADERBOARD_METRICS as readonly string[]).includes(value);
}

export function metricLabel(metric: LeaderboardMetric): string {
  if (!isMetric(metric)) throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
  return LEADERBOARD_METRIC_LABELS[metric];
}

function companyValueFor(input: LeaderboardCompanyInput): number {
  if (input.value !== undefined) {
    if (!isFiniteNumber(input.value)) throw new Error(`Company ${input.id} value must be a finite number.`);
    return companyValueBreakdown({ value: input.value }).total;
  }
  const breakdown = companyValueBreakdown({
    cash: input.cash,
    debt: input.debt,
    vehicles: input.vehicles,
    infrastructure: input.infrastructure,
    contractValue: input.contractValue,
  });
  return breakdown.total;
}

interface NormalizedCompany {
  id: number;
  name: string;
  isPlayer: boolean;
  value: number;
  profit: number;
  cargoDelivered: number;
  contractsCompleted: number;
}

function normalizeCompanies(companies: readonly LeaderboardCompanyInput[]): NormalizedCompany[] {
  if (!Array.isArray(companies)) throw new Error('Leaderboard companies must be a list.');
  if (companies.length === 0) throw new Error('Leaderboard needs at least one company.');
  const seen = new Set<number>();
  const normalized: NormalizedCompany[] = [];
  for (const raw of companies) {
    if (!isRecord(raw)) throw new Error('Each leaderboard company must be an object.');
    const id = raw.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
      throw new Error('Leaderboard company id must be a positive whole number.');
    }
    if (seen.has(id)) throw new Error(`Duplicate leaderboard company id: ${id}.`);
    seen.add(id);
    const name = raw.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(`Leaderboard company ${id} needs a name.`);
    }
    const profit = raw.profit;
    if (!isFiniteNumber(profit)) throw new Error(`Company ${id} profit must be a finite number.`);
    const cargoDelivered = raw.cargoDelivered;
    if (!isNonNegativeInt(cargoDelivered)) {
      throw new Error(`Company ${id} cargoDelivered must be a whole number that is zero or more.`);
    }
    const contractsCompleted = raw.contractsCompleted;
    if (!isNonNegativeInt(contractsCompleted)) {
      throw new Error(`Company ${id} contractsCompleted must be a whole number that is zero or more.`);
    }
    const input = raw as unknown as LeaderboardCompanyInput;
    normalized.push({
      id,
      name,
      isPlayer: input.isPlayer === true,
      value: companyValueFor(input),
      profit,
      cargoDelivered,
      contractsCompleted,
    });
  }
  normalized.sort((a, b) => a.id - b.id);
  return normalized;
}

interface MetricFields {
  value: number;
  profit: number;
  cargoDelivered: number;
  contractsCompleted: number;
}

function metricValue(company: MetricFields, metric: LeaderboardMetric): number {
  switch (metric) {
    case 'value':
      return company.value;
    case 'profit':
      return company.profit;
    case 'cargo':
      return company.cargoDelivered;
    case 'contracts':
      return company.contractsCompleted;
    default:
      throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
  }
}

/**
 * Rank companies by one metric from high to low. Equal metric values share a rank and
 * are marked tied; equal entries are ordered by company id. Input is never changed.
 */
export function rankLeaderboard(
  companies: readonly LeaderboardCompanyInput[],
  metric: LeaderboardMetric = 'value',
): Leaderboard {
  if (!isMetric(metric)) throw new Error(`Unknown leaderboard metric: ${String(metric)}.`);
  const normalized = normalizeCompanies(companies);
  const sorted = [...normalized].sort(
    (a, b) => metricValue(b, metric) - metricValue(a, metric) || a.id - b.id,
  );
  const entries: LeaderboardEntry[] = [];
  let previousValue: number | null = null;
  let previousRank = 0;
  for (let index = 0; index < sorted.length; index++) {
    const company = sorted[index]!;
    const value = metricValue(company, metric);
    let rank = index + 1;
    if (previousValue !== null && value === previousValue) rank = previousRank;
    previousValue = value;
    previousRank = rank;
    entries.push({
      rank,
      tied: false,
      companyId: company.id,
      companyName: company.name,
      isPlayer: company.isPlayer,
      value: company.value,
      profit: company.profit,
      cargoDelivered: company.cargoDelivered,
      contractsCompleted: company.contractsCompleted,
    });
  }
  const counts = new Map<number, number>();
  for (const entry of entries) counts.set(entry.rank, (counts.get(entry.rank) ?? 0) + 1);
  for (const entry of entries) entry.tied = (counts.get(entry.rank) ?? 0) > 1;
  return { metric, entries };
}

/** Leaderboards for every metric, in LEADERBOARD_METRICS order. */
export function allLeaderboards(
  companies: readonly LeaderboardCompanyInput[],
): Record<LeaderboardMetric, Leaderboard> {
  const boards = {} as Record<LeaderboardMetric, Leaderboard>;
  for (const metric of LEADERBOARD_METRICS) {
    boards[metric] = rankLeaderboard(companies, metric);
  }
  return boards;
}

/** Top-ranked entries of one board (more than one when the first rank is tied). */
export function leadersOf(leaderboard: Leaderboard): LeaderboardEntry[] {
  const top = leaderboard.entries[0];
  if (!top) return [];
  return leaderboard.entries.filter((entry) => entry.rank === top.rank);
}

function entryValue(entry: LeaderboardEntry, metric: LeaderboardMetric): number {
  return metricValue(entry, metric);
}

/** Rank of one company on one metric, with the same tie rule as rankLeaderboard. */
function rankOnMetric(entries: readonly LeaderboardEntry[], companyId: number, metric: LeaderboardMetric): number {
  const sorted = [...entries].sort(
    (a, b) => entryValue(b, metric) - entryValue(a, metric) || a.companyId - b.companyId,
  );
  let rank = 0;
  let previous: number | null = null;
  for (let index = 0; index < sorted.length; index++) {
    const entry = sorted[index]!;
    const value = entryValue(entry, metric);
    if (previous === null || value !== previous) rank = index + 1;
    previous = value;
    if (entry.companyId === companyId) return rank;
  }
  return 0;
}

/**
 * Compare the player with all other companies across every metric. The player is found by
 * playerCompanyId (default 1) or by the isPlayer flag. Strengths are metrics where the
 * player is strictly best, ties share the best value, gaps are metrics where a company is
 * ahead with the best company name and the difference.
 */
export function comparePlayer(
  leaderboard: Leaderboard,
  playerCompanyId = 1,
): CompanyComparison {
  if (!isRecord(leaderboard) || !Array.isArray(leaderboard.entries)) {
    throw new Error('Leaderboard is missing.');
  }
  if (!isMetric(leaderboard.metric)) {
    throw new Error(`Unknown leaderboard metric: ${String(leaderboard.metric)}.`);
  }
  if (leaderboard.entries.length === 0) {
    throw new Error('Leaderboard has no entries.');
  }
  const byId = new Map<number, LeaderboardEntry>();
  for (const entry of leaderboard.entries) {
    if (!isRecord(entry)) throw new Error('Leaderboard entry must be an object.');
    if (!Number.isInteger(entry.companyId)) throw new Error('Leaderboard entry needs a company id.');
    byId.set(entry.companyId, entry);
  }
  const player =
    byId.get(playerCompanyId) ?? leaderboard.entries.find((entry) => entry.isPlayer) ?? null;
  if (!player) throw new Error(`Player company ${playerCompanyId} is not on the leaderboard.`);

  const rows: ComparisonMetricRow[] = [];
  for (const metric of LEADERBOARD_METRICS) {
    let best = -Infinity;
    for (const entry of leaderboard.entries) {
      const value = entryValue(entry, metric);
      if (value > best) best = value;
    }
    let bestCompany = leaderboard.entries.find((entry) => entryValue(entry, metric) === best)!;
    for (const entry of leaderboard.entries) {
      if (
        entryValue(entry, metric) === best &&
        entry.companyId < bestCompany.companyId
      ) {
        bestCompany = entry;
      }
    }
    const playerValue = entryValue(player, metric);
    const bestHolders = leaderboard.entries.filter((entry) => entryValue(entry, metric) === best);
    const status: ComparisonStatus =
      playerValue < best ? 'gap' : bestHolders.length === 1 ? 'strength' : 'tied';
    rows.push({
      metric,
      label: LEADERBOARD_METRIC_LABELS[metric],
      player: playerValue,
      best,
      bestCompanyId: bestCompany.companyId,
      bestCompanyName: bestCompany.companyName,
      difference: playerValue - best,
      status,
      playerRank: rankOnMetric(leaderboard.entries, player.companyId, metric),
    });
  }
  const leader = leaderboard.entries[0]!;
  return {
    metric: leaderboard.metric,
    playerCompanyId: player.companyId,
    playerCompanyName: player.companyName,
    playerRank: leaderboard.entries.find((entry) => entry.companyId === player.companyId)?.rank ?? 0,
    leaderCompanyId: leader.companyId,
    leaderCompanyName: leader.companyName,
    strengths: rows.filter((row) => row.status === 'strength'),
    ties: rows.filter((row) => row.status === 'tied'),
    gaps: rows.filter((row) => row.status === 'gap'),
    rows,
  };
}

// --- RIV-015 live data ---------------------------------------------------------------

/** One cargo in the market share display: every company, including zero-unit companies. */
export interface RivalsMarketShareCargo {
  cargoId: string;
  cargoName: string;
  totalUnits: number;
  rows: MarketCargoTotalRow[];
}

/** Live state snapshot for the Rivals panel: leaderboards and market share by cargo. */
export interface LiveRivalsView {
  day: number;
  companies: LeaderboardCompanyInput[];
  leaderboards: Record<LeaderboardMetric, Leaderboard>;
  marketShare: RivalsMarketShareCargo[];
}

const INFRASTRUCTURE_CATEGORIES = new Set([
  'road_build',
  'depot_build',
  'station_build',
  'infrastructure_build',
]);

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nonNegativeNumber(value: unknown): number {
  return Math.max(0, finiteOrZero(value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function infrastructureFromLedger(ledger: readonly LedgerEntry[] | undefined): number {
  let total = 0;
  for (const entry of ledger ?? []) {
    if (!isRecord(entry)) continue;
    if (typeof entry.category !== 'string' || !INFRASTRUCTURE_CATEGORIES.has(entry.category)) continue;
    if (typeof entry.amount === 'number' && entry.amount < 0) total += -entry.amount;
  }
  return round2(total);
}

function deliveredUnitsForCompany(market: RivalMarketState | null, companyId: number): number {
  if (!market || !isRecord(market.delivered)) return 0;
  let total = 0;
  for (const regions of Object.values(market.delivered)) {
    if (!isRecord(regions)) continue;
    for (const companies of Object.values(regions)) {
      if (!isRecord(companies)) continue;
      const units = companies[String(companyId)];
      if (typeof units === 'number' && Number.isFinite(units) && units > 0) total += units;
    }
  }
  return Math.trunc(total);
}

function completedAwardsForCompany(market: RivalMarketState | null, companyId: number): number {
  if (!market || !Array.isArray(market.awards)) return 0;
  let count = 0;
  for (const award of market.awards) {
    if (isRecord(award) && award.companyId === companyId && award.status === 'completed') count += 1;
  }
  return count;
}

function marketStateOf(state: GameState): RivalMarketState | null {
  const raw = (state as { rivalMarket?: unknown }).rivalMarket;
  if (!isRecord(raw) || !isRecord(raw.delivered) || !Array.isArray(raw.companies)) return null;
  return raw as unknown as RivalMarketState;
}

function playerDebt(state: GameState, companyDebt: unknown): number {
  let loansDebt = 0;
  try {
    loansDebt = getTotalDebt(state);
  } catch {
    loansDebt = 0;
  }
  return Math.max(nonNegativeNumber(loansDebt), nonNegativeNumber(companyDebt));
}

/**
 * Build the live leaderboard input for the player company and every rival company on a
 * game state. Values use ECO-003 (cash, vehicle resale, infrastructure build spend and
 * debt), profit uses the ledger net, cargo uses market deliveries and contracts use market
 * awards (plus the player unlock contract list). Missing rival fields fall back safely.
 */
export function buildLiveLeaderboardCompanies(state: GameState): LeaderboardCompanyInput[] {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  const company: { id?: unknown; name?: unknown; debt?: unknown } = isRecord(state.company)
    ? state.company
    : {};
  const playerId =
    typeof company.id === 'number' && Number.isInteger(company.id) && company.id >= 1
      ? company.id
      : 1;
  const playerName =
    typeof company.name === 'string' && company.name.trim().length > 0 ? company.name : 'Player';
  const market = marketStateOf(state);
  const playerLedger = Array.isArray(state.ledger) ? state.ledger : [];
  const playerVehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  const unlocks = isRecord((state as { unlocks?: unknown }).unlocks)
    ? ((state as { unlocks?: { completedContracts?: unknown } }).unlocks ?? {})
    : {};
  const completedContractIds = Array.isArray(unlocks.completedContracts)
    ? unlocks.completedContracts.length
    : 0;
  const playerContracts = Math.max(
    completedAwardsForCompany(market, playerId),
    completedContractIds,
  );
  const companies: LeaderboardCompanyInput[] = [
    {
      id: playerId,
      name: playerName,
      isPlayer: true,
      cash: finiteOrZero(state.money),
      debt: playerDebt(state, company.debt),
      vehicles: playerVehicles,
      infrastructure: infrastructureFromLedger(playerLedger),
      profit: ledgerTotals(playerLedger).net,
      cargoDelivered: deliveredUnitsForCompany(market, playerId),
      contractsCompleted: playerContracts,
    },
  ];
  const seen = new Set<number>([playerId]);
  const rivals = Array.isArray((state as { rivals?: unknown }).rivals)
    ? ((state as { rivals?: unknown[] }).rivals ?? [])
    : [];
  for (const raw of rivals) {
    if (!isRecord(raw)) continue;
    const id = raw.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || seen.has(id)) continue;
    seen.add(id);
    const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name : `Rival ${id}`;
    const ledger = Array.isArray(raw.ledger) ? (raw.ledger as LedgerEntry[]) : [];
    const vehicles = Array.isArray(raw.vehicles) ? (raw.vehicles as CompanyValueInput['vehicles']) : [];
    companies.push({
      id,
      name,
      isPlayer: false,
      cash: finiteOrZero(raw.cash),
      debt: nonNegativeNumber(raw.debt),
      vehicles,
      infrastructure: infrastructureFromLedger(ledger),
      profit: ledgerTotals(ledger).net,
      cargoDelivered: deliveredUnitsForCompany(market, id),
      contractsCompleted: completedAwardsForCompany(market, id),
    });
  }
  return companies;
}

/**
 * Market share by cargo for every company from the live market state. Each cargo that has
 * at least one delivered unit lists every company in the leaderboard input, with zero
 * units when that company has no share. Rows are sorted by units high to low, then id.
 */
export function buildLiveMarketShare(
  state: GameState,
  companies: readonly LeaderboardCompanyInput[] = buildLiveLeaderboardCompanies(state),
): RivalsMarketShareCargo[] {
  const market = marketStateOf(state);
  if (!market) return [];
  const view = marketShareView(market);
  const byCargo = new Map<string, Map<number, number>>();
  for (const row of view.cargoTotals) {
    let bucket = byCargo.get(row.cargoId);
    if (!bucket) {
      bucket = new Map<number, number>();
      byCargo.set(row.cargoId, bucket);
    }
    bucket.set(row.companyId, (bucket.get(row.companyId) ?? 0) + row.units);
  }
  const result: RivalsMarketShareCargo[] = [];
  for (const cargoId of [...byCargo.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const bucket = byCargo.get(cargoId)!;
    const known = new Map<number, LeaderboardCompanyInput>();
    for (const company of companies) known.set(company.id, company);
    for (const row of view.cargoTotals) {
      if (row.cargoId !== cargoId || known.has(row.companyId)) continue;
      known.set(row.companyId, {
        id: row.companyId,
        name: row.companyName,
        isPlayer: row.isPlayer,
        profit: 0,
        cargoDelivered: 0,
        contractsCompleted: 0,
      });
    }
    let totalUnits = 0;
    for (const units of bucket.values()) totalUnits += units;
    if (totalUnits <= 0) continue;
    const rows: MarketCargoTotalRow[] = [];
    for (const company of known.values()) {
      const units = bucket.get(company.id) ?? 0;
      const share = units / totalUnits;
      rows.push({
        cargoId,
        companyId: company.id,
        companyName: company.name,
        isPlayer: company.isPlayer === true,
        units,
        share,
        sharePercent: round2(share * 100),
      });
    }
    rows.sort((a, b) => b.units - a.units || a.companyId - b.companyId);
    result.push({
      cargoId,
      cargoName: marketCargoName(cargoId),
      totalUnits,
      rows,
    });
  }
  return result;
}

/** Build the full live Rivals panel snapshot from a game state. */
export function buildLiveRivalsView(state: GameState): LiveRivalsView {
  const companies = buildLiveLeaderboardCompanies(state);
  return {
    day: Math.max(0, Math.floor(finiteOrZero(state.day))),
    companies,
    leaderboards: allLeaderboards(companies),
    marketShare: buildLiveMarketShare(state, companies),
  };
}
