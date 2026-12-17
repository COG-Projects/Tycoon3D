import type { GameState } from './types';

// FND-005 seeded simulation RNG. Plain TypeScript, no render code and no Math.random().
//
// The generator is mulberry32: a small, fast, fully deterministic 32-bit PRNG. Its whole
// state is { seed, state, draws } and lives on GameState.rngState. The field is plain JSON,
// so saveGame (JSON.stringify) keeps it and the v8/v9 validators pass it back on load.
// Simulation rules must call nextRandom/nextInt/nextChance/pickRandom with the game state
// instead of Math.random(), so the same seed and the same actions give the same result.

export interface RngState {
  // Seed after normalization to an unsigned 32-bit integer. Kept for provenance and reset.
  seed: number;
  // Current mulberry32 internal state, an unsigned 32-bit integer.
  state: number;
  // Number of random values drawn since the seed or last reset.
  draws: number;
}

export type ReadonlyRngState = Readonly<RngState>;

// Add the RNG state to the shared game state type. The property stays optional for old saves
// and for code that has not initialized the RNG yet; ensureRngState fills it in.
declare module './types' {
  interface GameState {
    rngState?: RngState;
  }
}

const UINT32_MAX = 0xffffffff;
const MULBERRY_INCREMENT = 0x6d2b79f5;

// Normalize any seed to an unsigned 32-bit integer. Bad or non-finite seeds become 0.
export function normalizeSeed(seed: number): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return 0;
  return Math.trunc(seed) >>> 0;
}

export function isRngState(value: unknown): value is RngState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.seed !== 'number' ||
    !Number.isInteger(candidate.seed) ||
    candidate.seed < 0 ||
    candidate.seed > UINT32_MAX
  ) {
    return false;
  }
  if (
    typeof candidate.state !== 'number' ||
    !Number.isInteger(candidate.state) ||
    candidate.state < 0 ||
    candidate.state > UINT32_MAX
  ) {
    return false;
  }
  if (
    typeof candidate.draws !== 'number' ||
    !Number.isInteger(candidate.draws) ||
    candidate.draws < 0 ||
    !Number.isSafeInteger(candidate.draws)
  ) {
    return false;
  }
  return true;
}

export function createRngState(seed: number): RngState {
  const normalized = normalizeSeed(seed);
  return { seed: normalized, state: normalized, draws: 0 };
}

function snapshot(state: RngState): ReadonlyRngState {
  return Object.freeze({ seed: state.seed, state: state.state, draws: state.draws });
}

function ensureMutableRng(state: GameState, seedOverride?: number): RngState {
  const existing = state.rngState;
  if (isRngState(existing)) return existing;
  const fresh = createRngState(seedOverride === undefined ? state.seed : seedOverride);
  state.rngState = fresh;
  return fresh;
}

// Read the stored RNG state without creating or changing it. Returns null when uninitialized.
export function readRngState(state: GameState): ReadonlyRngState | null {
  const existing = state.rngState;
  if (!isRngState(existing)) return null;
  return snapshot(existing);
}

// Return a frozen copy of the RNG state, creating and storing it from the game seed (or an
// explicit seed when the current state is missing or invalid). An existing valid state is kept.
export function ensureRngState(state: GameState, seed?: number): ReadonlyRngState {
  return snapshot(ensureMutableRng(state, seed));
}

// Replace the stored RNG state with a validated copy. Throws on a malformed state object.
export function setRngState(state: GameState, rng: RngState): ReadonlyRngState {
  if (!isRngState(rng)) throw new TypeError('Invalid RNG state.');
  const copy: RngState = { seed: rng.seed, state: rng.state, draws: rng.draws };
  state.rngState = copy;
  return snapshot(copy);
}

// Start a fresh sequence from the given seed, or from the game seed when omitted.
export function resetRngState(state: GameState, seed?: number): ReadonlyRngState {
  const fresh = createRngState(seed === undefined ? state.seed : seed);
  state.rngState = fresh;
  return snapshot(fresh);
}

// Next uniform float in [0, 1). This advances and stores the RNG state on the game state.
export function nextRandom(state: GameState): number {
  const rng = ensureMutableRng(state);
  const next = (rng.state + MULBERRY_INCREMENT) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  rng.state = next;
  rng.draws += 1;
  return value;
}

// Uniform integer in [0, maxExclusive). Throws without drawing when maxExclusive is not a
// positive integer.
export function nextInt(state: GameState, maxExclusive: number): number {
  if (
    typeof maxExclusive !== 'number' ||
    !Number.isSafeInteger(maxExclusive) ||
    maxExclusive < 1
  ) {
    throw new RangeError('maxExclusive must be a positive safe integer.');
  }
  return Math.floor(nextRandom(state) * maxExclusive);
}

// Uniform integer in [minInclusive, maxInclusive]. Both bounds must be safe integers with
// min <= max. Throws without drawing when the range is invalid.
export function nextIntRange(state: GameState, minInclusive: number, maxInclusive: number): number {
  if (
    typeof minInclusive !== 'number' ||
    typeof maxInclusive !== 'number' ||
    !Number.isSafeInteger(minInclusive) ||
    !Number.isSafeInteger(maxInclusive) ||
    maxInclusive < minInclusive
  ) {
    throw new RangeError('minInclusive and maxInclusive must be safe integers with min <= max.');
  }
  const span = maxInclusive - minInclusive + 1;
  if (!Number.isSafeInteger(span)) throw new RangeError('Range is too large.');
  return minInclusive + Math.floor(nextRandom(state) * span);
}

// True with the given probability. Probability 0 and 1 do not draw or advance the state.
// Values outside [0, 1] are clamped by that rule; non-finite values throw without drawing.
export function nextChance(state: GameState, probability: number): boolean {
  if (typeof probability !== 'number' || !Number.isFinite(probability)) {
    throw new RangeError('probability must be a finite number.');
  }
  if (probability <= 0) return false;
  if (probability >= 1) return true;
  return nextRandom(state) < probability;
}

// Pick one item uniformly. An empty list returns undefined without drawing.
export function pickRandom<T>(state: GameState, items: readonly T[]): T | undefined {
  if (!items || items.length === 0) return undefined;
  return items[nextInt(state, items.length)];
}

// JSON helpers for isolated RNG snapshots and tests. Game saves serialize the whole state,
// including rngState, through saveGame/loadGame.
export function serializeRngState(rng: RngState): string {
  if (!isRngState(rng)) throw new TypeError('Invalid RNG state.');
  return JSON.stringify({ seed: rng.seed, state: rng.state, draws: rng.draws });
}

export function parseRngState(serialized: string): RngState | null {
  if (typeof serialized !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (!isRngState(raw)) return null;
  return { seed: raw.seed, state: raw.state, draws: raw.draws };
}
