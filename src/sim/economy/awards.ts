// ECO-007 awards and milestones. Plain TypeScript, no Three.js and no DOM/UI coupling.
//
// Awards trigger from company stats. Evaluation is deterministic and idempotent: an award that
// has already been granted is never granted again, and every newly granted award emits one event.
// Award state is plain JSON-safe data, so it saves and loads without loss.
//
// ECO-020 adds the live award path for the tick and finance panel wiring:
// - awardCompanyStats(state) derives the five award stats from real company state (ledger
//   deliveries, routes, owned vehicles and company value);
// - applyGameAwards(state) evaluates the awards, pays each new reward once into company cash
//   through the ledger, emits exactly one news line per new award and stores the award state in
//   the optional root field `awards` on GameState. The v8 save validator keeps extra root
//   fields, so a reload restores the granted awards and never pays twice;
// - awardNewsLines(events) builds the plain news lines for the UI.

import { collectCompanyMilestoneStats, type MilestoneCompanySource } from '../unlocks/milestones';
import type { GameState, LedgerEntry } from '../types';
import { LEDGER_NOTE_MAX, recordOtherIncome } from './ledger';

export const AWARD_STATE_VERSION = 1 as const;

export type AwardStat = string;

export interface AwardDefinition {
  id: string;
  name: string;
  description: string;
  // Stat key to read from the company stats record.
  stat: AwardStat;
  // Threshold the stat must reach (inclusive) to grant the award.
  threshold: number;
  // Optional reward paid when the award is granted.
  reward?: number;
  // Optional milestone key this award feeds. Defaults to its id.
  milestoneKey?: string;
}

export interface AwardProgress {
  awardId: string;
  stat: string;
  current: number;
  threshold: number;
  remaining: number;
  met: boolean;
  granted: boolean;
}

export interface AwardEvent {
  type: 'award';
  awardId: string;
  name: string;
  description: string;
  reward: number;
  milestoneKey: string;
  day: number | null;
  stat: string;
  current: number;
  threshold: number;
}

export interface AwardState {
  version: typeof AWARD_STATE_VERSION;
  awarded: string[];
  // Progress snapshots for every evaluated award, including ungranted ones.
  progress: Record<string, AwardProgress>;
  // Rewards paid so far.
  rewardsPaid: number;
}

export interface AwardEvaluation {
  state: AwardState;
  newlyAwarded: AwardDefinition[];
  events: AwardEvent[];
  progress: AwardProgress[];
}

export const DEFAULT_AWARDS: readonly AwardDefinition[] = [
  {
    id: 'first_delivery',
    name: 'First Delivery',
    description: 'Complete your first delivery.',
    stat: 'deliveries',
    threshold: 1,
    reward: 100,
  },
  {
    id: 'ten_deliveries',
    name: 'Ten Deliveries',
    description: 'Complete ten deliveries.',
    stat: 'deliveries',
    threshold: 10,
    reward: 500,
  },
  {
    id: 'first_route',
    name: 'First Route',
    description: 'Create your first route.',
    stat: 'routes',
    threshold: 1,
    reward: 150,
  },
  {
    id: 'fleet_starter',
    name: 'Fleet Starter',
    description: 'Own three vehicles.',
    stat: 'vehiclesOwned',
    threshold: 3,
    reward: 300,
  },
  {
    id: 'company_value_100k',
    name: 'Rising Value',
    description: 'Reach $100,000 in company value.',
    stat: 'companyValue',
    threshold: 100_000,
    reward: 1_000,
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function nonNegative(value: unknown): number {
  return Math.max(0, finiteNumber(value));
}

function cleanAwarded(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const awarded: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) continue;
    const id = item.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    awarded.push(id);
  }
  return awarded;
}

function statValue(stats: unknown, key: string): number {
  if (!isRecord(stats)) return 0;
  const direct = stats[key];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  // Support nested company.stats style records.
  if (isRecord(stats.stats)) return statValue(stats.stats, key);
  return 0;
}

function normalizeThreshold(value: unknown): number {
  const number = finiteNumber(value);
  return number < 0 ? 0 : number;
}

function normalizeAward(award: unknown): AwardDefinition | null {
  if (!isRecord(award)) return null;
  const id = typeof award.id === 'string' ? award.id.trim() : '';
  const name = typeof award.name === 'string' ? award.name.trim() : '';
  const description = typeof award.description === 'string' ? award.description.trim() : '';
  const stat = typeof award.stat === 'string' ? award.stat.trim() : '';
  if (id.length === 0 || name.length === 0 || stat.length === 0) return null;
  const definition: AwardDefinition = {
    id,
    name,
    description,
    stat,
    threshold: normalizeThreshold(award.threshold),
  };
  if (award.reward !== undefined) definition.reward = finiteNumber(award.reward);
  if (typeof award.milestoneKey === 'string' && award.milestoneKey.trim().length > 0) {
    definition.milestoneKey = award.milestoneKey.trim();
  }
  return definition;
}

export function createAwardState(): AwardState {
  return { version: AWARD_STATE_VERSION, awarded: [], progress: {}, rewardsPaid: 0 };
}

export function normalizeAwardState(raw: unknown): AwardState {
  if (!isRecord(raw)) return createAwardState();
  const awarded = cleanAwarded(raw.awarded);
  const progress: Record<string, AwardProgress> = {};
  if (isRecord(raw.progress)) {
    for (const [key, value] of Object.entries(raw.progress)) {
      if (!isRecord(value)) continue;
      progress[key] = {
        awardId: typeof value.awardId === 'string' ? value.awardId : key,
        stat: typeof value.stat === 'string' ? value.stat : '',
        current: finiteNumber(value.current),
        threshold: nonNegative(value.threshold),
        remaining: nonNegative(value.remaining),
        met: value.met === true,
        granted: value.granted === true,
      };
    }
  }
  return {
    version: AWARD_STATE_VERSION,
    awarded,
    progress,
    rewardsPaid: nonNegative(raw.rewardsPaid),
  };
}

export function readAwardState(raw: unknown): AwardState {
  return normalizeAwardState(raw);
}

export function saveAwardState(state: AwardState): AwardState {
  return normalizeAwardState(state);
}

export function awardProgressFor(
  definition: AwardDefinition,
  stats: unknown,
  granted: boolean,
): AwardProgress {
  const current = statValue(stats, definition.stat);
  const threshold = nonNegative(definition.threshold);
  const remaining = Math.max(0, threshold - current);
  return {
    awardId: definition.id,
    stat: definition.stat,
    current,
    threshold,
    remaining,
    met: current >= threshold,
    granted,
  };
}

export function evaluateAwards(
  stats: unknown,
  state: AwardState = createAwardState(),
  definitions: readonly AwardDefinition[] = DEFAULT_AWARDS,
  day: number | null = null,
): AwardEvaluation {
  const normalizedState = normalizeAwardState(state);
  const awardedSet = new Set(normalizedState.awarded);
  const normalizedDefinitions = definitions
    .map(normalizeAward)
    .filter((definition): definition is AwardDefinition => definition !== null);

  const progress: AwardProgress[] = [];
  const newlyAwarded: AwardDefinition[] = [];
  const events: AwardEvent[] = [];
  const nextAwarded = [...normalizedState.awarded];
  const nextProgress: Record<string, AwardProgress> = { ...normalizedState.progress };
  let rewardsPaid = normalizedState.rewardsPaid;

  for (const definition of normalizedDefinitions) {
    const granted = awardedSet.has(definition.id);
    const itemProgress = awardProgressFor(definition, stats, granted);
    progress.push(itemProgress);
    nextProgress[definition.id] = itemProgress;

    if (!granted && itemProgress.met) {
      newlyAwarded.push(definition);
      awardedSet.add(definition.id);
      nextAwarded.push(definition.id);
      const reward = nonNegative(definition.reward);
      rewardsPaid += reward;
      nextProgress[definition.id] = { ...itemProgress, granted: true };
      events.push({
        type: 'award',
        awardId: definition.id,
        name: definition.name,
        description: definition.description,
        reward,
        milestoneKey: definition.milestoneKey ?? definition.id,
        day: Number.isFinite(day as number) ? (day as number) : null,
        stat: definition.stat,
        current: itemProgress.current,
        threshold: itemProgress.threshold,
      });
    }
  }

  const nextState: AwardState = {
    version: AWARD_STATE_VERSION,
    awarded: nextAwarded,
    progress: nextProgress,
    rewardsPaid,
  };

  return { state: nextState, newlyAwarded, events, progress };
}

// Apply award evaluation to a state and return the new state plus events.
export function applyAwards(
  stats: unknown,
  state: AwardState = createAwardState(),
  definitions: readonly AwardDefinition[] = DEFAULT_AWARDS,
  day: number | null = null,
): AwardEvaluation {
  return evaluateAwards(stats, state, definitions, day);
}

export function awardProgress(
  state: AwardState,
  definitions: readonly AwardDefinition[] = DEFAULT_AWARDS,
  stats?: unknown,
): AwardProgress[] {
  const normalizedState = normalizeAwardState(state);
  const awardedSet = new Set(normalizedState.awarded);
  return definitions
    .map(normalizeAward)
    .filter((definition): definition is AwardDefinition => definition !== null)
    .map((definition) => awardProgressFor(definition, stats, awardedSet.has(definition.id)));
}

export function hasAward(state: AwardState, awardId: string): boolean {
  return normalizeAwardState(state).awarded.includes(awardId);
}

export function listAwarded(state: AwardState): string[] {
  return [...normalizeAwardState(state).awarded];
}

// JSON round-trip helpers.
export function serializeAwardState(state: AwardState): AwardState {
  return normalizeAwardState(state);
}

export function parseAwardState(raw: unknown): AwardState {
  return normalizeAwardState(raw);
}

// --- ECO-020 live awards: company stats, payouts and news lines -------------------------

// The five award stats in the form the award definitions read.
export interface AwardCompanyStats {
  deliveries: number;
  routes: number;
  vehiclesOwned: number;
  companyValue: number;
}

// GameState with the optional award state root field. Older saves omit it.
export type GameStateWithAwards = GameState & { awards?: AwardState };

// One plain news line for one newly granted award.
export interface AwardNewsLine {
  awardId: string;
  title: string;
  message: string;
  // Single-line text for a feed row or toast.
  text: string;
  severity: 'good';
  // Stable key per award id, so the same award never produces a second news line.
  dedupeKey: string;
  reward: number;
  day: number | null;
}

// Result of one live award pass on a game state.
export interface GameAwardResult {
  // Award state stored on the game state after this pass.
  state: AwardState;
  newlyAwarded: AwardDefinition[];
  events: AwardEvent[];
  // Exactly one news line per newly granted award, in DEFAULT_AWARDS order.
  news: AwardNewsLine[];
  // Reward money paid into company cash in this pass.
  paid: number;
  // Ledger rows for the reward payments, one per paid award.
  entries: LedgerEntry[];
}

export interface GameAwardOptions {
  // Award definitions to evaluate. Default: DEFAULT_AWARDS.
  definitions?: readonly AwardDefinition[];
  // Game day written on events and news lines. Default: state.day.
  day?: number;
}

function formatDollars(amount: number): string {
  const whole = Math.round(amount);
  return `$${String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

// Award stats from real company state. Ledger deliveries, routes, owned vehicles and company
// value (cash plus fleet resale) drive the counters; explicit company.stats values act as a
// floor, so tracked and derived progress never reduce a counter. The input is not changed.
export function awardCompanyStats(source: MilestoneCompanySource | GameState): AwardCompanyStats {
  const counters = collectCompanyMilestoneStats(source as MilestoneCompanySource);
  return {
    deliveries: counters.deliveries,
    routes: counters.routes,
    vehiclesOwned: counters.vehiclesOwned,
    companyValue: counters.companyValue,
  };
}

// One news line for one award event. The dedupe key is per award id.
export function awardNewsLine(event: AwardEvent): AwardNewsLine {
  const reward = nonNegative(event.reward);
  const money = formatDollars(reward);
  return {
    awardId: event.awardId,
    title: `Award: ${event.name}`,
    message: `${event.description} Reward paid: ${money}.`,
    text: `Award: ${event.name} — ${event.description} +${money}`,
    severity: 'good',
    dedupeKey: `award:${event.awardId}`,
    reward,
    day: event.day,
  };
}

// Exactly one news line per award event, in the same order.
export function awardNewsLines(events: readonly AwardEvent[]): AwardNewsLine[] {
  if (!Array.isArray(events)) throw new Error('Award events must be a list.');
  return events.map((event) => awardNewsLine(event));
}

function isValidAwardState(raw: unknown): raw is AwardState {
  return (
    isRecord(raw) &&
    raw.version === AWARD_STATE_VERSION &&
    Array.isArray(raw.awarded) &&
    raw.awarded.every((id) => typeof id === 'string') &&
    isRecord(raw.progress) &&
    nonNegative(raw.rewardsPaid) === raw.rewardsPaid
  );
}

// Read the award state in the optional root field `awards` on the game state. Missing or
// malformed state becomes a fresh award state attached to the game state.
export function getGameAwardState(state: GameState): AwardState {
  if (!isRecord(state)) throw new Error('Award state needs a game state.');
  const holder = state as GameStateWithAwards;
  if (isValidAwardState(holder.awards)) return holder.awards;
  const fresh = createAwardState();
  holder.awards = fresh;
  return fresh;
}

// Evaluate awards from real company stats, pay each new reward once into company cash through
// the ledger and return one news line per new award. The award state is stored on the game
// state, so a second call or a call after a reload pays nothing and emits no news.
export function applyGameAwards(state: GameState, options: GameAwardOptions = {}): GameAwardResult {
  if (!isRecord(state)) throw new Error('Award payout needs a game state.');
  const rawOptions: unknown = options;
  if (!isRecord(rawOptions)) throw new Error('Award payout options must be an object.');
  if (!Array.isArray(state.ledger) || typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    throw new Error('Award payout needs a game state with cash and a ledger.');
  }
  const definitions = options.definitions ?? DEFAULT_AWARDS;
  const stats = awardCompanyStats(state);
  const awardState = getGameAwardState(state);
  const rawDay = options.day === undefined ? state.day : options.day;
  const day =
    typeof rawDay === 'number' && Number.isFinite(rawDay) && rawDay >= 0 ? Math.floor(rawDay) : null;
  const evaluation = evaluateAwards(stats, awardState, definitions, day);
  const news = awardNewsLines(evaluation.events);
  const entries: LedgerEntry[] = [];
  let paid = 0;
  for (const event of evaluation.events) {
    const reward = nonNegative(event.reward);
    if (reward <= 0) continue;
    const note = `Award: ${event.name}`.slice(0, LEDGER_NOTE_MAX);
    entries.push(recordOtherIncome(state, { amount: reward, note }));
    paid += reward;
  }
  (state as GameStateWithAwards).awards = evaluation.state;
  return {
    state: evaluation.state,
    newlyAwarded: evaluation.newlyAwarded,
    events: evaluation.events,
    news,
    paid,
    entries,
  };
}
