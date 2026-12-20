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
import { LIVE_VEHICLE_REGISTRY } from '../fleet/liveMovement';
import type { GameState, LedgerEntry } from '../types';
import type { VehicleRegistry } from '../unlocks/registry';
import {
  marketShareView,
  type RivalMarketState,
  type RivalMarketView,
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

// --- Live game state builders (RIV-015) ---
// The live Rivals panel reads the player company (state.company, state.money, state.vehicles,
// state.ledger) and the rival companies and market on the game state (RIV-012). These helpers
// turn that live state into leaderboard inputs and leaderboards without changing it.

export interface LeaderboardLiveOptions {
  /** Registry used to value vehicle resale. Default: every vehicle type in the game. */
  registry?: VehicleRegistry;
  /** Extra infrastructure value added to the player company value. */
  infrastructureValue?: number;
  /** Extra contract value added to the player company value. */
  contractValue?: number;
}

export interface LiveRivalsData {
  readonly inputs: readonly LeaderboardCompanyInput[];
  readonly leaderboards: Record<LeaderboardMetric, Leaderboard>;
  readonly playerCompanyId: number;
  /** Market share view for the live market, or null when the state has no market. */
  readonly market: RivalMarketView | null;
}

function finiteOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function ledgerNet(ledger: readonly LedgerEntry[]): number {
  if (!Array.isArray(ledger)) return 0;
  try {
    const net = ledgerTotals(ledger).net;
    return Number.isFinite(net) ? net : 0;
  } catch {
    return 0;
  }
}

// Delivered cargo units and completed contracts per company from the live market state.
function marketTotals(market: unknown): {
  cargoByCompany: Map<number, number>;
  contractsByCompany: Map<number, number>;
} {
  const cargoByCompany = new Map<number, number>();
  const contractsByCompany = new Map<number, number>();
  if (!isRecord(market)) return { cargoByCompany, contractsByCompany };
  const delivered = market.delivered;
  if (isRecord(delivered)) {
    for (const regions of Object.values(delivered)) {
      if (!isRecord(regions)) continue;
      for (const companies of Object.values(regions)) {
        if (!isRecord(companies)) continue;
        for (const [companyId, units] of Object.entries(companies)) {
          const id = Number(companyId);
          if (!Number.isInteger(id) || id < 1) continue;
          if (typeof units !== 'number' || !Number.isFinite(units) || units <= 0) continue;
          cargoByCompany.set(id, (cargoByCompany.get(id) ?? 0) + Math.floor(units));
        }
      }
    }
  }
  if (Array.isArray(market.awards)) {
    for (const award of market.awards) {
      if (!isRecord(award) || award.status !== 'completed') continue;
      const id = award.companyId;
      if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) continue;
      contractsByCompany.set(id, (contractsByCompany.get(id) ?? 0) + 1);
    }
  }
  return { cargoByCompany, contractsByCompany };
}

function playerValueInput(
  state: GameState,
  registry: VehicleRegistry,
  options: LeaderboardLiveOptions,
): { id: number; name: string; value: number } {
  const company = isRecord(state.company) ? (state.company as unknown as Record<string, unknown>) : null;
  const rawId = company?.id;
  const id = typeof rawId === 'number' && Number.isInteger(rawId) && rawId >= 1 ? rawId : 1;
  const rawName = company?.name;
  const name = typeof rawName === 'string' && rawName.trim().length > 0 ? rawName.trim() : 'Player';
  const cash = finiteOrZero(state.money);
  let loanDebt = 0;
  try {
    loanDebt = finiteOrZero(getTotalDebt(state));
  } catch {
    loanDebt = 0;
  }
  const companyDebt = finiteOrZero(company?.debt);
  const debt = Math.max(0, loanDebt, companyDebt);
  const vehicles = Array.isArray(state.vehicles) ? state.vehicles : [];
  const breakdown = companyValueBreakdown({
    cash,
    vehicles,
    debt,
    registry,
    infrastructure: Math.max(0, finiteOrZero(options.infrastructureValue)),
    contracts: finiteOrZero(options.contractValue),
  });
  return { id, name, value: breakdown.total };
}

/**
 * Leaderboard inputs for the live game: the player company first, then every rival on the
 * state. Value is company value (cash + vehicle resale + options - debt), profit is the net
 * ledger total, cargo and contracts come from the live market state. Never changes state.
 */
export function leaderboardInputsFromState(
  state: GameState,
  options: LeaderboardLiveOptions = {},
): LeaderboardCompanyInput[] {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new Error('Leaderboard options must be an object.');
  }
  const registry: VehicleRegistry = options.registry ?? LIVE_VEHICLE_REGISTRY;
  const player = playerValueInput(state, registry, options);
  const { cargoByCompany, contractsByCompany } = marketTotals(state.rivalMarket);
  const playerLedger = Array.isArray(state.ledger) ? state.ledger : [];
  const inputs: LeaderboardCompanyInput[] = [
    {
      id: player.id,
      name: player.name,
      isPlayer: true,
      value: player.value,
      profit: ledgerNet(playerLedger),
      cargoDelivered: cargoByCompany.get(player.id) ?? 0,
      contractsCompleted: contractsByCompany.get(player.id) ?? 0,
    },
  ];
  const seen = new Set<number>([player.id]);
  const rivals = Array.isArray(state.rivals) ? state.rivals : [];
  for (const rival of rivals) {
    if (!isRecord(rival)) continue;
    const id = rival.id;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1 || seen.has(id)) continue;
    const rawName = rival.name;
    if (typeof rawName !== 'string' || rawName.trim().length === 0) continue;
    seen.add(id);
    const cash = finiteOrZero(rival.cash);
    const debt = Math.max(0, finiteOrZero(rival.debt));
    const vehicles = Array.isArray(rival.vehicles) ? rival.vehicles : [];
    const breakdown = companyValueBreakdown({ cash, vehicles, debt, registry });
    const ledger = Array.isArray(rival.ledger) ? rival.ledger : [];
    inputs.push({
      id,
      name: rawName.trim(),
      isPlayer: false,
      value: breakdown.total,
      profit: ledgerNet(ledger),
      cargoDelivered: cargoByCompany.get(id) ?? 0,
      contractsCompleted: contractsByCompany.get(id) ?? 0,
    });
  }
  return inputs;
}

/** Market share view for the live game market, or null when the state has no market. */
export function marketShareFromState(state: GameState): RivalMarketView | null {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  const market = state.rivalMarket;
  if (!isRecord(market)) return null;
  try {
    return marketShareView(market as unknown as RivalMarketState);
  } catch {
    return null;
  }
}

/** Live leaderboards plus market share for the Rivals panel. Never changes state. */
export function rivalsDataFromState(
  state: GameState,
  options: LeaderboardLiveOptions = {},
): LiveRivalsData {
  const inputs = leaderboardInputsFromState(state, options);
  return {
    inputs,
    leaderboards: allLeaderboards(inputs),
    playerCompanyId: inputs[0]?.id ?? 1,
    market: marketShareFromState(state),
  };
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
