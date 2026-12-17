// Rival difficulty and catch-up data (RIV-009). Plain TypeScript data, no Three.js.
//
// Difficulty comes from the ECO-009 levels (easy, normal, hard). It changes only two
// things for rivals:
// - startingCapitalMultiplier: multiplies rival starting cash (same value as the ECO-009
//   rivalStrength, so rival starting capital stays tied to the shared difficulty profile);
// - expansionPaceMultiplier: multiplies how fast rivals expand (more days between steps at
//   a pace below 1, fewer days at a pace above 1).
// It never changes rules, costs, cargo payments or vehicle stats.
//
// Catch-up is a fairness rule for companies that trail the leader. A trailing company gets
// a small expansion pace bonus that grows with its gap behind the leader and stops at
// maxBonus. The leader (every company tied at the top value) gets no bonus, so catch-up
// never cheats the leader and never changes costs or rules. The gap is relative:
// (leaderValue - value) / leaderValue, clamped to 0..1. When the leader value is zero or
// less, a trailing company counts as the full gap.

import type { DifficultyLevel } from '../economy/difficulty';

export interface RivalDifficultyProfileDef {
  level: DifficultyLevel;
  /** Multiplier for rival starting capital. Must match ECO-009 rivalStrength. */
  startingCapitalMultiplier: number;
  /** Multiplier for rival expansion pace before catch-up. Must match ECO-009 rivalStrength. */
  expansionPaceMultiplier: number;
}

export interface RivalCatchUpRules {
  /** Base game days between rival expansion steps at pace 1. */
  baseExpansionDays: number;
  /** Relative gap behind the leader where catch-up starts; at or below it the bonus is 0. */
  gapThreshold: number;
  /** Relative gap where the full catch-up bonus is reached. */
  fullBonusGap: number;
  /** Most extra expansion pace a trailing company can get (0.3 = +30% pace). */
  maxBonus: number;
}

export const RIVAL_DIFFICULTY_PROFILES: Readonly<
  Record<DifficultyLevel, RivalDifficultyProfileDef>
> = Object.freeze({
  easy: Object.freeze({
    level: 'easy',
    startingCapitalMultiplier: 0.75,
    expansionPaceMultiplier: 0.75,
  }),
  normal: Object.freeze({
    level: 'normal',
    startingCapitalMultiplier: 1,
    expansionPaceMultiplier: 1,
  }),
  hard: Object.freeze({
    level: 'hard',
    startingCapitalMultiplier: 1.25,
    expansionPaceMultiplier: 1.25,
  }),
});

export const RIVAL_CATCH_UP_RULES: RivalCatchUpRules = Object.freeze({
  baseExpansionDays: 10,
  gapThreshold: 0.1,
  fullBonusGap: 0.6,
  maxBonus: 0.3,
});
