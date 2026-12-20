// RIV-016: live rival runtime hook for the day rollover. Plain TypeScript, no Three.js.
//
// The live tick calls tickLiveRivals once on each live day rollover. The rival runtime is
// idempotent per game day: every rival advances only while company.day < state.day, so
// repeated calls on the same day (for example after a save and load) do nothing.
// Missing rival fields are a safe no-op so old saves and plain sandbox states keep ticking.

import type { GameState } from '../types';
import { LIVE_VEHICLE_REGISTRY } from '../fleet/liveMovement';
import {
  advanceRivalRuntime,
  type RivalRuntimeOptions,
  type RivalRuntimeResult,
} from './runtime';

export interface LiveRivalTickResult {
  /** Runtime result when rival world fields exist on the state, otherwise null. */
  runtime: RivalRuntimeResult | null;
  /** True when the rival runtime changed rival companies, scenario goals or market state. */
  advanced: boolean;
  /** Error text when bad rival data stopped the advance; the live tick keeps running. */
  error: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** True when the state carries any live rival world field. */
export function hasLiveRivalState(state: GameState): boolean {
  if (!isRecord(state)) return false;
  return (
    Array.isArray(state.rivals) ||
    state.rivalMarket !== undefined ||
    state.scenarioRun !== undefined
  );
}

/**
 * Advance the live rival runtime for the current game day. Safe to call every tick and
 * safe to call again on the same day: rivals advance only while their own day is behind
 * state.day, so a save and load never causes a second advance for one game day.
 * Bad rival data is reported in the result and never throws into the live tick.
 */
export function tickLiveRivals(
  state: GameState,
  options: RivalRuntimeOptions = {},
): LiveRivalTickResult {
  if (!isRecord(state)) {
    return { runtime: null, advanced: false, error: 'Game state must be an object.' };
  }
  if (!hasLiveRivalState(state)) {
    return { runtime: null, advanced: false, error: null };
  }
  try {
    // Live games use every vehicle type (trucks, rail, aircraft and ships), like the live
    // fleet tick. Callers can still pass a narrower registry through options.
    const runtimeOptions: RivalRuntimeOptions =
      options.registry === undefined && options.fleet?.registry === undefined
        ? { ...options, registry: LIVE_VEHICLE_REGISTRY }
        : options;
    const runtime = advanceRivalRuntime(state, runtimeOptions);
    return { runtime, advanced: runtime.changed, error: null };
  } catch (error) {
    return { runtime: null, advanced: false, error: errorMessage(error) };
  }
}

/** Alias with the day-rollover name used by the live tick. */
export function advanceLiveRivals(
  state: GameState,
  options: RivalRuntimeOptions = {},
): LiveRivalTickResult {
  return tickLiveRivals(state, options);
}
