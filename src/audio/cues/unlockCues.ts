import type { SoundName, SoundPlayOptions } from '../synth';

// AUD-006: progress and reward cues for unlocks, completed contracts, awards
// and alerts. The synth set has no dedicated unlock/contract/award sound, so
// each cue is a short recipe over existing SoundNames with its own pitch,
// delay and order. Every recipe has a different signature, so the four cues
// are distinct by design.

export type RewardCueKind = 'unlock' | 'contract' | 'award';

export interface CuePlay {
  readonly sound: SoundName;
  readonly opts?: SoundPlayOptions;
}

export interface CueEngine {
  play(name: SoundName, opts?: SoundPlayOptions): void;
  isMuted?(): boolean;
  isHidden?(): boolean;
}

// Event types that map to each reward cue. Both camelCase and the
// contract/award snake_case names emitted by ECO-006 and ECO-007 are listed.
export const REWARD_CUE_TYPES: Readonly<Record<RewardCueKind, readonly string[]>> = Object.freeze({
  unlock: Object.freeze([
    'unlockGranted',
    'unlockUnlocked',
    'unlock',
    'vehicleUnlocked',
    'vehicleTypeUnlocked',
    'typeUnlocked',
  ]),
  contract: Object.freeze([
    'contractCompleted',
    'contractComplete',
    'contract_completed',
    'contractFinished',
  ]),
  award: Object.freeze(['awardGranted', 'awardEarned', 'award', 'award_unlocked']),
});

const KIND_BY_TYPE = new Map<string, RewardCueKind>();
for (const kind of Object.keys(REWARD_CUE_TYPES) as RewardCueKind[]) {
  for (const type of REWARD_CUE_TYPES[kind]) KIND_BY_TYPE.set(type, kind);
}

// Reward cue kind for one event type, or null when it is not a reward event.
export function rewardCueKind(type: string): RewardCueKind | null {
  return KIND_BY_TYPE.get(type) ?? null;
}

// Distinct recipes over the existing synth set. Alert stays the single
// 'alert' sound played by Director.onAlert; the three reward recipes use
// different sounds and shapes from it and from each other.
export const REWARD_CUES: Readonly<Record<RewardCueKind, readonly CuePlay[]>> = Object.freeze({
  // Bright rising three-note chime, slightly higher than the plain stop chime.
  unlock: Object.freeze([
    Object.freeze({ sound: 'stopRebuilt', opts: Object.freeze({ pitch: 1.15 }) }),
  ]),
  // Falling resolve followed by the reward coin.
  contract: Object.freeze([
    Object.freeze({ sound: 'ordersClear', opts: Object.freeze({ pitch: 1.1 }) }),
    Object.freeze({ sound: 'coin', opts: Object.freeze({ pitch: 1.05, delay: 0.24 }) }),
  ]),
  // Full-load fanfare then a high chime.
  award: Object.freeze([
    Object.freeze({ sound: 'fullLoaded', opts: Object.freeze({ pitch: 1.08 }) }),
    Object.freeze({ sound: 'stopRebuilt', opts: Object.freeze({ pitch: 1.25, delay: 0.22 }) }),
  ]),
});

export const ALERT_CUE_SOUND: SoundName = 'alert';

export interface RewardCueSignature {
  readonly kind: RewardCueKind;
  readonly plays: readonly CuePlay[];
}

export function rewardCueSignature(kind: RewardCueKind): RewardCueSignature {
  return { kind, plays: REWARD_CUES[kind] };
}

// Stable text signature for distinctness checks.
export function rewardCueFingerprint(kind: RewardCueKind): string {
  return REWARD_CUES[kind]
    .map((play) => `${play.sound}:${(play.opts?.pitch ?? 1).toFixed(3)}:${(play.opts?.delay ?? 0).toFixed(3)}`)
    .join('|');
}

// Play one reward cue. Muted, hidden and paused states stay silent and still
// let the caller keep the claim, so a cue never plays late after a load or a
// resume. Returns true when the cue was released to the engine.
export function playRewardCue(
  kind: RewardCueKind,
  engine: CueEngine,
  opts: { paused?: boolean } = {},
): boolean {
  if (opts.paused) return false;
  if (typeof engine.isMuted === 'function' && engine.isMuted()) return false;
  if (typeof engine.isHidden === 'function' && engine.isHidden()) return false;
  for (const play of REWARD_CUES[kind]) {
    engine.play(play.sound, play.opts ? { ...play.opts } : undefined);
  }
  return true;
}

// Claim key per reward identity. Duplicate events for the same unlock,
// contract or award share one key and stay silent; a new identity plays once.
export function rewardCueKey(
  kind: RewardCueKind,
  payload: Record<string, unknown>,
  stamp: number,
): string {
  const candidates: unknown[] = [
    payload.typeId,
    payload.unlockId,
    payload.vehicleTypeId,
    payload.contractId,
    payload.awardId,
    payload.id,
    payload.name,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) {
      return `${kind}:${candidate}`;
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return `${kind}:${candidate}`;
    }
  }
  return `${kind}:tick:${stamp}`;
}
