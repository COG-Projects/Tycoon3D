// ECO-007 awards and milestones. Plain TypeScript, no Three.js and no DOM/UI coupling.
//
// Awards trigger from company stats. Evaluation is deterministic and idempotent: an award that
// has already been granted is never granted again, and every newly granted award emits one event.
// Award state is plain JSON-safe data, so it saves and loads without loss.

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
