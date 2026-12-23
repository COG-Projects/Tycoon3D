// ECO-020 monthly performance rating and league title. Plain TypeScript, no Three.js and no
// DOM/UI coupling. All state is plain JSON data.
//
// The rating follows the OpenTTD detailed performance rating idea (0 to 1000 points, nine
// parts, each part scoring a share of the total from one company stat) with targets scaled to
// the Tycoon 3D economy:
// - vehicles, stops, lowest vehicle profit, deliveries, routes, cash and debt come from the
//   fleet, stop records, ledger and company state;
// - lowest and highest quarterly revenue come from operating income rows in the ledger over
//   the last four 90-day quarters (one quarter = three 30-day months, one year = four quarters);
// - every part scores linearly from 0 points at value 0 up to its maximum at the target;
//   debt scores full points at zero debt and 0 points at the debt target;
// - the sum is clamped to 0 to 1000 and maps to a league title.
//
// The monthly rating recomputes once per game month (30 days) from the real company stats.
// recomputeMonthlyRating(state) stores one snapshot per month in the optional root field
// `rating` on GameState: { version, lastMonth, current, history }. A second call in the same
// month changes nothing, and the v8 save validator keeps extra root fields, so a reload never
// adds a second snapshot for a month.

import { AIRPORT_KIND_DEFS } from '../air/airports';
import type { GameState } from '../types';
import { DOCK_KIND_DEFS } from '../water/docks';
import { getTotalDebt } from './loans';

export const RATING_RULES = Object.freeze({
  saveVersion: 1,
  // Highest possible rating.
  maxRating: 1000,
  // Rating month length: a fixed 30 days. It is not tied to the 28-31 day calendar month.
  daysPerMonth: 30,
  // One quarter is three months; revenue windows use the last four quarters.
  monthsPerQuarter: 3,
  quartersPerYear: 4,
  // Most monthly snapshots kept in the history.
  historyLimit: 24,
});

export const RATING_DAYS_PER_QUARTER = RATING_RULES.daysPerMonth * RATING_RULES.monthsPerQuarter;

// --- League titles ----------------------------------------------------------------------

export const LEAGUE_TITLE_IDS = [
  'engineer',
  'traffic_manager',
  'transport_coordinator',
  'route_supervisor',
  'director',
  'chief_executive',
  'chairperson',
  'president',
  'tycoon',
] as const;
export type LeagueTitle = (typeof LEAGUE_TITLE_IDS)[number];

export interface LeagueTitleInfo {
  id: LeagueTitle;
  label: string;
  // Inclusive rating range that grants this title.
  min: number;
  max: number;
}

// OpenTTD company league table bands: 128-point steps, then 64-point steps for the top two.
export const LEAGUE_TITLES: readonly LeagueTitleInfo[] = Object.freeze([
  { id: 'engineer', label: 'Engineer', min: 0, max: 127 },
  { id: 'traffic_manager', label: 'Traffic Manager', min: 128, max: 255 },
  { id: 'transport_coordinator', label: 'Transport Coordinator', min: 256, max: 383 },
  { id: 'route_supervisor', label: 'Route Supervisor', min: 384, max: 511 },
  { id: 'director', label: 'Director', min: 512, max: 639 },
  { id: 'chief_executive', label: 'Chief Executive', min: 640, max: 767 },
  { id: 'chairperson', label: 'Chairperson', min: 768, max: 895 },
  { id: 'president', label: 'President', min: 896, max: 959 },
  { id: 'tycoon', label: 'Tycoon', min: 960, max: 1000 },
]);

export function leagueTitleFor(rating: number): LeagueTitleInfo {
  const value = typeof rating === 'number' && Number.isFinite(rating) ? Math.floor(rating) : 0;
  const clamped = Math.min(RATING_RULES.maxRating, Math.max(0, value));
  return (
    LEAGUE_TITLES.find((title) => clamped >= title.min && clamped <= title.max) ??
    LEAGUE_TITLES[LEAGUE_TITLES.length - 1]!
  );
}

// --- Rating parts and stats -------------------------------------------------------------

export const RATING_PART_IDS = [
  'vehicles',
  'stations',
  'lowestVehicleProfit',
  'lowestQuarterlyRevenue',
  'highestQuarterlyRevenue',
  'deliveries',
  'routes',
  'cash',
  'debt',
] as const;
export type RatingPartId = (typeof RATING_PART_IDS)[number];

export interface RatingStats {
  // Owned vehicles. Sold vehicles do not count.
  vehicles: number;
  // Owned stops: truck stops, rail stations, docks and airports. Depots and hangars do not count.
  stations: number;
  // Lowest lifetime profit of an owned vehicle (income minus running cost), in dollars.
  lowestVehicleProfit: number;
  // Lowest quarterly operating revenue over the last four quarters, in dollars.
  lowestQuarterlyRevenue: number;
  // Highest quarterly operating revenue over the last four quarters, in dollars.
  highestQuarterlyRevenue: number;
  // Deliveries booked in the ledger, or the larger unlock milestone counter.
  deliveries: number;
  // Routes on the company route list.
  routes: number;
  // Company cash, in dollars.
  cash: number;
  // Outstanding company debt: loans plus company debt, in dollars.
  debt: number;
}

export interface RatingRule {
  id: RatingPartId;
  label: string;
  // Points when the stat reaches the target.
  maxPoints: number;
  // Stat value for full points. For debt this is the value that scores zero points.
  target: number;
}

// Nine parts, 1000 points in total.
export const RATING_PARTS: readonly RatingRule[] = Object.freeze([
  { id: 'vehicles', label: 'Vehicles', maxPoints: 100, target: 20 },
  { id: 'stations', label: 'Stops', maxPoints: 100, target: 20 },
  { id: 'lowestVehicleProfit', label: 'Lowest vehicle profit', maxPoints: 100, target: 5_000 },
  { id: 'lowestQuarterlyRevenue', label: 'Lowest quarterly revenue', maxPoints: 50, target: 25_000 },
  { id: 'highestQuarterlyRevenue', label: 'Highest quarterly revenue', maxPoints: 100, target: 100_000 },
  { id: 'deliveries', label: 'Deliveries', maxPoints: 400, target: 500 },
  { id: 'routes', label: 'Routes', maxPoints: 50, target: 8 },
  { id: 'cash', label: 'Cash', maxPoints: 50, target: 1_000_000 },
  { id: 'debt', label: 'Debt', maxPoints: 50, target: 50_000 },
]);

// Ledger income categories that count as operating revenue. Loan receipts and vehicle sales
// are financing and asset moves, not revenue.
export const RATING_REVENUE_CATEGORIES = ['delivery', 'contract_reward', 'other_income'] as const;

export interface RatingPart {
  id: RatingPartId;
  label: string;
  // Points earned for this part.
  points: number;
  maxPoints: number;
  value: number;
  target: number;
}

export interface PerformanceRating {
  // Whole rating from 0 to 1000.
  rating: number;
  title: LeagueTitle;
  titleLabel: string;
  // One entry per part in RATING_PARTS order.
  parts: RatingPart[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nonNegative(value: unknown): number {
  return Math.max(0, finiteNumber(value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

// Missing or non-numeric fields count as zero. Values are never clamped here, so a loss or a
// debt stays visible in the breakdown.
export function normalizeRatingStats(raw: unknown): RatingStats {
  const source = asRecord(raw) ?? {};
  const stats = {} as RatingStats;
  for (const id of RATING_PART_IDS) stats[id] = finiteNumber(source[id]);
  return stats;
}

// --- Rating calculation -----------------------------------------------------------------

// Score one part from 0 to maxPoints. Positive stats score linearly up to the target; debt
// scores full points at zero and zero points at the debt target.
function scorePart(rule: RatingRule, value: number): number {
  const target = rule.target > 0 ? rule.target : 0;
  if (target === 0) return rule.id === 'debt' ? rule.maxPoints : 0;
  const fraction =
    rule.id === 'debt'
      ? clamp01(1 - nonNegative(value) / target)
      : clamp01(nonNegative(value) / target);
  return Math.max(0, Math.min(rule.maxPoints, Math.round(fraction * rule.maxPoints)));
}

// Deterministic performance rating and league title from a stats snapshot. The input is not
// changed. Debt and negative profits count against the company; values above a target cap.
export function calculatePerformanceRating(stats: unknown): PerformanceRating {
  const normalized = normalizeRatingStats(stats);
  const parts: RatingPart[] = [];
  let total = 0;
  for (const rule of RATING_PARTS) {
    const value = normalized[rule.id];
    const points = scorePart(rule, value);
    total += points;
    parts.push({
      id: rule.id,
      label: rule.label,
      points,
      maxPoints: rule.maxPoints,
      value,
      target: rule.target,
    });
  }
  const rating = Math.max(0, Math.min(RATING_RULES.maxRating, total));
  const title = leagueTitleFor(rating);
  return { rating, title: title.id, titleLabel: title.label, parts };
}

// --- Real company stats from a game state -----------------------------------------------

function ownedVehicles(vehicles: unknown): Record<string, unknown>[] {
  if (!Array.isArray(vehicles)) return [];
  return vehicles.filter(
    (vehicle): vehicle is Record<string, unknown> =>
      isRecord(vehicle) && vehicle.status !== 'sold',
  );
}

function countStops(state: Record<string, unknown>): number {
  let count = Array.isArray(state.stations) ? state.stations.length : 0;
  const railStations =
    isRecord(state.railStations) && Array.isArray(state.railStations.stations)
      ? state.railStations.stations.length
      : 0;
  count += railStations;
  if (isRecord(state.docks) && Array.isArray(state.docks.docks)) {
    for (const dock of state.docks.docks) {
      if (!isRecord(dock) || typeof dock.kind !== 'string') continue;
      const def = (DOCK_KIND_DEFS as Record<string, { role?: string } | undefined>)[dock.kind];
      if (def?.role === 'stop') count += 1;
    }
  }
  if (isRecord(state.airports) && Array.isArray(state.airports.airports)) {
    for (const airport of state.airports.airports) {
      if (!isRecord(airport) || typeof airport.kind !== 'string') continue;
      const def = (AIRPORT_KIND_DEFS as Record<string, { role?: string } | undefined>)[airport.kind];
      if (def?.role === 'airport') count += 1;
    }
  }
  return count;
}

// Lowest and highest operating revenue over the four quarters that end with the current one.
// Missing quarters count as zero revenue.
function quarterlyRevenue(ledger: unknown, day: number): { lowest: number; highest: number } {
  const quarter = Math.floor(day / RATING_DAYS_PER_QUARTER);
  const first = quarter - (RATING_RULES.quartersPerYear - 1);
  const totals = new Array<number>(RATING_RULES.quartersPerYear).fill(0);
  if (Array.isArray(ledger)) {
    for (const entry of ledger) {
      if (!isRecord(entry)) continue;
      if (
        typeof entry.category !== 'string' ||
        !(RATING_REVENUE_CATEGORIES as readonly string[]).includes(entry.category)
      ) {
        continue;
      }
      const amount = entry.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) continue;
      const entryDay = entry.day;
      if (
        typeof entryDay !== 'number' ||
        !Number.isFinite(entryDay) ||
        entryDay < 0 ||
        entryDay > day
      ) {
        continue;
      }
      const index = Math.floor(entryDay / RATING_DAYS_PER_QUARTER) - first;
      if (index < 0 || index >= totals.length) continue;
      totals[index] += amount;
    }
  }
  const rounded = totals.map(roundCents);
  return { lowest: Math.min(...rounded), highest: Math.max(...rounded) };
}

function countDeliveries(state: Record<string, unknown>): number {
  let ledgerDeliveries = 0;
  if (Array.isArray(state.ledger)) {
    for (const entry of state.ledger) {
      if (
        isRecord(entry) &&
        entry.category === 'delivery' &&
        typeof entry.amount === 'number' &&
        entry.amount > 0
      ) {
        ledgerDeliveries += 1;
      }
    }
  }
  const milestones =
    isRecord(state.unlocks) && isRecord(state.unlocks.milestones) ? state.unlocks.milestones : null;
  const tracked = milestones ? Math.floor(nonNegative(milestones.deliveries)) : 0;
  return Math.max(ledgerDeliveries, tracked);
}

function companyDebt(state: Record<string, unknown>): number {
  let loanDebt = 0;
  try {
    loanDebt = getTotalDebt(state as unknown as GameState);
  } catch {
    loanDebt = 0;
  }
  const debt = isRecord(state.company) ? finiteNumber(state.company.debt) : 0;
  return Math.max(nonNegative(loanDebt), nonNegative(debt));
}

// Derive the rating stats snapshot from real company state. Missing or older-save fields
// fall back to zero. The input is not changed.
export function collectRatingStats(state: unknown): RatingStats {
  if (!isRecord(state)) throw new Error('Rating stats need a game state.');
  const vehicles = ownedVehicles(state.vehicles);
  let lowestVehicleProfit = 0;
  if (vehicles.length > 0) {
    lowestVehicleProfit = Infinity;
    for (const vehicle of vehicles) {
      const profit = roundCents(
        finiteNumber(vehicle.incomeTotal) - finiteNumber(vehicle.runningCostTotal),
      );
      if (profit < lowestVehicleProfit) lowestVehicleProfit = profit;
    }
    if (!Number.isFinite(lowestVehicleProfit)) lowestVehicleProfit = 0;
  }
  const rawDay = state.day;
  const day = typeof rawDay === 'number' && Number.isFinite(rawDay) && rawDay > 0 ? Math.floor(rawDay) : 0;
  const revenue = quarterlyRevenue(state.ledger, day);
  return {
    vehicles: vehicles.length,
    stations: countStops(state),
    lowestVehicleProfit,
    lowestQuarterlyRevenue: revenue.lowest,
    highestQuarterlyRevenue: revenue.highest,
    deliveries: countDeliveries(state),
    routes: Array.isArray(state.routes) ? state.routes.length : 0,
    cash: finiteNumber(state.money),
    debt: companyDebt(state),
  };
}

// Live performance rating for the current company stats. Pure read: the game state is not
// changed. Use this for a live breakdown or a preview between monthly snapshots.
export function currentPerformanceRating(state: GameState): PerformanceRating {
  return calculatePerformanceRating(collectRatingStats(state));
}

// --- Monthly rating state ---------------------------------------------------------------

export interface MonthlyRatingRecord {
  // Whole month index: floor(day / 30).
  month: number;
  // Game day of the snapshot.
  day: number;
  // Whole rating from 0 to 1000.
  rating: number;
  title: LeagueTitle;
  titleLabel: string;
}

export interface RatingState {
  version: typeof RATING_RULES.saveVersion;
  // Month index of the newest snapshot, or null before the first snapshot.
  lastMonth: number | null;
  // Rating snapshot for lastMonth, or null before the first snapshot.
  current: MonthlyRatingRecord | null;
  // Older monthly snapshots, oldest first, at most RATING_RULES.historyLimit entries.
  history: MonthlyRatingRecord[];
}

// GameState with the optional rating state root field. Older saves omit it.
export type GameStateWithRating = GameState & { rating?: RatingState };

export interface MonthlyRatingResult {
  // True when this call computed a new monthly snapshot.
  changed: boolean;
  // Month index of the current snapshot: floor(state.day / 30).
  month: number;
  // Snapshot for that month (the stored record when changed is false).
  current: MonthlyRatingRecord;
  // Snapshot replaced by this call, or null when nothing was replaced.
  replaced: MonthlyRatingRecord | null;
  // Full breakdown when this call computed a rating; null when the month was already done.
  performance: PerformanceRating | null;
  // Rating state stored on the game state after this call.
  state: RatingState;
}

export function monthForDay(day: number): number {
  const value = typeof day === 'number' && Number.isFinite(day) && day > 0 ? Math.floor(day) : 0;
  return Math.floor(value / RATING_RULES.daysPerMonth);
}

export function createRatingState(): RatingState {
  return { version: RATING_RULES.saveVersion, lastMonth: null, current: null, history: [] };
}

function normalizeRatingRecord(raw: unknown): MonthlyRatingRecord | null {
  const source = asRecord(raw);
  if (!source) return null;
  if (typeof source.month !== 'number' || !Number.isInteger(source.month) || source.month < 0) return null;
  if (typeof source.day !== 'number' || !Number.isInteger(source.day) || source.day < 0) return null;
  if (typeof source.rating !== 'number' || !Number.isFinite(source.rating)) return null;
  const rating = Math.max(0, Math.min(RATING_RULES.maxRating, Math.floor(source.rating)));
  const title = leagueTitleFor(rating);
  return { month: source.month, day: source.day, rating, title: title.id, titleLabel: title.label };
}

function isValidRatingRecord(raw: unknown): raw is MonthlyRatingRecord {
  return normalizeRatingRecord(raw) !== null;
}

function isValidRatingState(raw: unknown): raw is RatingState {
  return (
    isRecord(raw) &&
    raw.version === RATING_RULES.saveVersion &&
    (raw.lastMonth === null || (typeof raw.lastMonth === 'number' && Number.isInteger(raw.lastMonth) && raw.lastMonth >= 0)) &&
    (raw.current === null || isValidRatingRecord(raw.current)) &&
    Array.isArray(raw.history) &&
    raw.history.every((record) => isValidRatingRecord(record))
  );
}

// Sanitize rating state from a save or a plain copy. Bad records are dropped, titles are
// recomputed from the rating and history is capped. Bad or missing input becomes fresh state.
export function normalizeRatingState(raw: unknown): RatingState {
  if (!isRecord(raw)) return createRatingState();
  const current = normalizeRatingRecord(raw.current);
  const history: MonthlyRatingRecord[] = [];
  if (Array.isArray(raw.history)) {
    for (const item of raw.history) {
      const record = normalizeRatingRecord(item);
      if (record) history.push(record);
    }
  }
  history.sort((a, b) => a.month - b.month);
  while (history.length > RATING_RULES.historyLimit) history.shift();
  let lastMonth: number | null =
    typeof raw.lastMonth === 'number' && Number.isInteger(raw.lastMonth) && raw.lastMonth >= 0
      ? raw.lastMonth
      : null;
  if (current) lastMonth = lastMonth === null ? current.month : Math.max(lastMonth, current.month);
  return { version: RATING_RULES.saveVersion, lastMonth, current, history };
}

// Read the rating state in the optional root field `rating` on the game state. Missing or
// malformed state becomes fresh (or sanitized) rating state attached to the game state.
export function getGameRatingState(state: GameState): RatingState {
  if (!isRecord(state)) throw new Error('Rating state needs a game state.');
  const holder = state as GameStateWithRating;
  if (isValidRatingState(holder.rating)) return holder.rating;
  const next = normalizeRatingState(holder.rating);
  holder.rating = next;
  return next;
}

// Recompute the monthly performance rating from real company stats when the game month
// (30 days) changed. The first call for a state adds the current month; later calls in the
// same month change nothing and return the stored snapshot. The previous snapshot moves to
// history, so a reload or a repeated call never adds the same month twice.
export function recomputeMonthlyRating(state: GameState): MonthlyRatingResult {
  if (!isRecord(state)) throw new Error('Monthly rating needs a game state.');
  if (typeof state.day !== 'number' || !Number.isFinite(state.day) || state.day < 0) {
    throw new Error('Monthly rating needs a non-negative game day.');
  }
  const day = Math.floor(state.day);
  const month = monthForDay(day);
  const ratingState = getGameRatingState(state);
  if (ratingState.current !== null && ratingState.lastMonth === month && ratingState.current.month === month) {
    return {
      changed: false,
      month,
      current: ratingState.current,
      replaced: null,
      performance: null,
      state: ratingState,
    };
  }
  const performance = calculatePerformanceRating(collectRatingStats(state));
  const record: MonthlyRatingRecord = {
    month,
    day,
    rating: performance.rating,
    title: performance.title,
    titleLabel: performance.titleLabel,
  };
  const replaced = ratingState.current;
  const history = [...ratingState.history];
  if (replaced !== null && replaced.month !== record.month) history.push(replaced);
  history.sort((a, b) => a.month - b.month);
  while (history.length > RATING_RULES.historyLimit) history.shift();
  const next: RatingState = {
    version: RATING_RULES.saveVersion,
    lastMonth: month,
    current: record,
    history,
  };
  (state as GameStateWithRating).rating = next;
  return { changed: true, month, current: record, replaced, performance, state: next };
}
