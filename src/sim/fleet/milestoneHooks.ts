import { SETTINGS } from '../../data/settings';
import { dateFromDay } from '../date';
import { readVehicleUnlocks } from '../save/vehicleUnlocks';
import {
  MILESTONE_VEHICLE_REGISTRY,
  MilestoneUnlockEmitter,
  collectCompanyMilestoneStats,
  flattenMilestoneCounters,
  newlyUnlockedTypes,
  type CompanyMilestoneCounters,
  type MilestoneTypeProgress,
  type UnlockEvent,
} from '../unlocks/milestones';
import type { VehicleRegistry } from '../unlocks/registry';
import { cloneUnlockState, mergeMilestones } from '../unlocks/state';
import type { GameState } from '../types';
import type { UnlockState } from './types';

// VEH-009 fleet milestone hooks. Plain TypeScript, no Three.js.
// Reads company counters from a GameState (ledger deliveries, routes, owned vehicles, company
// value, transport counts and cargo class units), merges them into UnlockState milestones,
// emits one unlock event per newly unlocked vehicle type and returns the updated dealership
// unlock input. applyMilestoneUnlocks writes the merged UnlockState back into game.unlocks.

export interface MilestoneSyncOptions {
  // Vehicle registry for unlock rules. Default: MILESTONE_VEHICLE_REGISTRY.
  readonly registry?: VehicleRegistry;
  // Game year override. Default: computed from game.day and SETTINGS.startYear.
  readonly year?: number;
  // First game year for day zero. Default: SETTINGS.startYear.
  readonly startingYear?: number;
  // Day placed on unlock events. Default: game.day.
  readonly day?: number;
  // Shared emitter that remembers announced type IDs across calls. Default: a fresh emitter.
  readonly emitter?: MilestoneUnlockEmitter;
}

// Input the dealership panel takes for its unlock state (DealershipViewInput subset).
export interface DealershipUnlockUpdate {
  readonly unlockState: UnlockState;
  readonly year: number;
}

export interface MilestoneSyncResult {
  readonly year: number;
  readonly day: number;
  // Detailed counters with transport and cargo class breakdowns.
  readonly stats: CompanyMilestoneCounters;
  // Flattened milestone keys ready for UnlockState.milestones.
  readonly counters: Readonly<Record<string, number>>;
  // Unlock state before this sync.
  readonly previousState: UnlockState;
  // Unlock state after merging the counters.
  readonly unlockState: UnlockState;
  readonly changed: boolean;
  // Type IDs that became unlocked in this sync, whether or not the emitter had announced them.
  readonly unlockedTypeIds: readonly string[];
  // Unlock events emitted in this sync (at most one per type ID).
  readonly events: readonly UnlockEvent[];
  // Updated dealership input; pass to DealershipPanel.update or buildDealershipView.
  readonly dealership: DealershipUnlockUpdate;
}

export interface MilestoneApplyResult extends MilestoneSyncResult {
  readonly game: GameState;
}

export function resolveGameYear(game: Pick<GameState, 'day'>, startingYear?: number): number {
  const start =
    typeof startingYear === 'number' && Number.isFinite(startingYear)
      ? Math.floor(startingYear)
      : SETTINGS.startYear;
  const rawDay = game && typeof game.day === 'number' && Number.isFinite(game.day) && game.day > 0 ? game.day : 0;
  return dateFromDay(Math.floor(rawDay), start).year;
}

function gameDay(game: Pick<GameState, 'day'>, override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) return Math.floor(override);
  return game && typeof game.day === 'number' && Number.isFinite(game.day) && game.day > 0
    ? Math.floor(game.day)
    : 0;
}

function sameIdList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  if (set.size !== a.length) {
    // Duplicate IDs in a malformed list: compare order instead.
    return a.every((id, index) => id === b[index]);
  }
  return b.every((id) => set.has(id));
}

// True when two unlock states differ in milestones, granted type IDs or completed contracts.
export function unlockStateChanged(previous: UnlockState, next: UnlockState): boolean {
  if (!sameIdList(previous.unlockedTypeIds, next.unlockedTypeIds)) return true;
  if (!sameIdList(previous.completedContracts, next.completedContracts)) return true;
  const previousKeys = Object.keys(previous.milestones);
  const nextKeys = Object.keys(next.milestones);
  if (previousKeys.length !== nextKeys.length) return true;
  for (const key of nextKeys) {
    if (previous.milestones[key] !== next.milestones[key]) return true;
  }
  return false;
}

function validateGame(game: unknown): asserts game is GameState {
  if (!isRecord(game) || !Array.isArray(game.vehicles)) {
    throw new TypeError('Milestone hooks need a game state with vehicles.');
  }
  if (game.routes !== undefined && !Array.isArray(game.routes)) {
    throw new TypeError('Game state routes must be a list.');
  }
  if (game.ledger !== undefined && !Array.isArray(game.ledger)) {
    throw new TypeError('Game state ledger must be a list.');
  }
}

// Pure sync: read the company counters, merge them into a copy of the unlock state, find newly
// unlocked vehicle types and emit their unlock events. game.unlocks is never changed.
export function syncMilestoneUnlocks(game: GameState, options: MilestoneSyncOptions = {}): MilestoneSyncResult {
  validateGame(game);
  const rawOptions: unknown = options;
  if (rawOptions === null || typeof rawOptions !== 'object' || Array.isArray(rawOptions)) {
    throw new TypeError('Milestone sync options must be an object.');
  }
  const opts = rawOptions as MilestoneSyncOptions;
  if (opts.year !== undefined && (typeof opts.year !== 'number' || !Number.isFinite(opts.year))) {
    throw new TypeError('Milestone sync year must be a finite number.');
  }
  if (
    opts.startingYear !== undefined &&
    (typeof opts.startingYear !== 'number' || !Number.isFinite(opts.startingYear))
  ) {
    throw new TypeError('Milestone sync startingYear must be a finite number.');
  }
  if (opts.day !== undefined && (typeof opts.day !== 'number' || !Number.isFinite(opts.day) || opts.day < 0)) {
    throw new TypeError('Milestone sync day must be a non-negative number.');
  }
  const registry = opts.registry ?? MILESTONE_VEHICLE_REGISTRY;
  const rawRegistry: unknown = registry;
  if (
    rawRegistry === null ||
    typeof rawRegistry !== 'object' ||
    Array.isArray(rawRegistry) ||
    !Array.isArray((rawRegistry as VehicleRegistry).types) ||
    !((rawRegistry as VehicleRegistry).byId instanceof Map)
  ) {
    throw new TypeError('Milestone sync registry must be a vehicle registry.');
  }
  if (opts.emitter !== undefined && !(opts.emitter instanceof MilestoneUnlockEmitter)) {
    throw new TypeError('Milestone sync emitter must be a MilestoneUnlockEmitter.');
  }

  const day = gameDay(game, opts.day);
  const year =
    opts.year !== undefined ? opts.year : resolveGameYear(game, opts.startingYear ?? SETTINGS.startYear);
  const previousState = readVehicleUnlocks(game);
  const stats = collectCompanyMilestoneStats(game, registry);
  const counters = flattenMilestoneCounters(stats);
  const unlockState = mergeMilestones(previousState, counters);
  const candidates: MilestoneTypeProgress[] = newlyUnlockedTypes(previousState, unlockState, year, registry);
  const emitter = opts.emitter ?? new MilestoneUnlockEmitter();
  const events = emitter.emitNewUnlocks(candidates, { year, day });
  const changed = unlockStateChanged(previousState, unlockState);

  return {
    year,
    day,
    stats,
    counters,
    previousState: cloneUnlockState(previousState),
    unlockState: cloneUnlockState(unlockState),
    changed,
    unlockedTypeIds: candidates.map((candidate) => candidate.type.id),
    events,
    dealership: { unlockState: cloneUnlockState(unlockState), year },
  };
}

// Sync and write the merged UnlockState back into game.unlocks. Company counters, grants and
// completed contracts stay as they are or keep the larger milestone value.
export function applyMilestoneUnlocks(
  game: GameState,
  options: MilestoneSyncOptions = {},
): MilestoneApplyResult {
  const result = syncMilestoneUnlocks(game, options);
  game.unlocks = cloneUnlockState(result.unlockState);
  return { ...result, game };
}

// Apply the shared milestone hooks for the live tick after one or more deliveries were booked.
// Counters come from the game state (ledger deliveries, routes, vehicles, company value,
// transport counts and cargo class units); unlock state changes only through
// MilestoneUnlockHooks.apply. Malformed state is skipped so the live tick keeps running.
export function applyLiveDeliveryMilestones(
  game: GameState,
  hooks: MilestoneUnlockHooks,
): MilestoneApplyResult | null {
  if (!(hooks instanceof MilestoneUnlockHooks)) {
    throw new TypeError('Live delivery milestones need MilestoneUnlockHooks.');
  }
  try {
    return hooks.apply(game);
  } catch {
    return null;
  }
}

// Stateful hook for one game session. Keeps one emitter so a type ID is announced at most once
// across every sync call. Use sync for a pure read or apply to also update game.unlocks.
export class MilestoneUnlockHooks {
  readonly emitter: MilestoneUnlockEmitter;
  private readonly registry: VehicleRegistry;
  private readonly yearOverride: number | undefined;
  private readonly startingYear: number | undefined;
  private readonly dayOverride: number | undefined;

  constructor(options: MilestoneSyncOptions = {}) {
    const raw: unknown = options;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TypeError('Milestone hooks options must be an object.');
    }
    const opts = raw as MilestoneSyncOptions;
    this.registry = opts.registry ?? MILESTONE_VEHICLE_REGISTRY;
    this.yearOverride = opts.year;
    this.startingYear = opts.startingYear;
    this.dayOverride = opts.day;
    this.emitter = opts.emitter ?? new MilestoneUnlockEmitter();
  }

  onUnlock(listener: (event: UnlockEvent) => void): () => void {
    return this.emitter.onUnlock(listener);
  }

  subscribe(listener: (event: UnlockEvent) => void): () => void {
    return this.emitter.subscribe(listener);
  }

  get events(): readonly UnlockEvent[] {
    return this.emitter.events;
  }

  private options(): MilestoneSyncOptions {
    const options: { -readonly [K in keyof MilestoneSyncOptions]: MilestoneSyncOptions[K] } = {
      registry: this.registry,
      emitter: this.emitter,
    };
    if (this.yearOverride !== undefined) options.year = this.yearOverride;
    if (this.startingYear !== undefined) options.startingYear = this.startingYear;
    if (this.dayOverride !== undefined) options.day = this.dayOverride;
    return options;
  }

  // Pure read: computes counters and events without changing game.unlocks.
  sync(game: GameState): MilestoneSyncResult {
    return syncMilestoneUnlocks(game, this.options());
  }

  // Sync and update game.unlocks. Emits at most one event per vehicle type over the session.
  apply(game: GameState): MilestoneApplyResult {
    return applyMilestoneUnlocks(game, this.options());
  }

  // Forget announced type IDs and event history.
  reset(): void {
    this.emitter.reset();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
