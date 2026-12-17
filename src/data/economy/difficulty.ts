// Difficulty profiles for the economy lane. Plain TypeScript data, no Three.js.
//
// docs/GAME_DESIGN.md section 7: difficulty changes starting money, loan limits, rival
// strength and event pressure. It never changes the rules, costs or vehicle stats.
//
// - startingMoney: player cash at the start of a new game.
// - loanLimits: the ECO-002 loan limits (smallest and largest single loan, most total debt,
//   most active loans). The daily interest rate stays the shared LOAN_RULES rate at every
//   level, so borrowing costs never change with difficulty.
// - rivalStrength: multiplier on rival starting capital and expansion pace. 1 is the normal
//   fair game. Rivals still pay the same costs and obey the same rules at every level.
// - eventPressure: multiplier on how often and how hard adverse events press the company
//   (industry and town events, economic downturns). 1 is the normal rate. Base prices, cargo
//   payments and vehicle stats never change with difficulty.
//
// Normal matches the shared defaults: SETTINGS.startingMoney ($50,000) and the ECO-002
// LOAN_RULES limits. Easy gives more cash, bigger loans and softer rivals and events. Hard
// gives less cash, tighter loans and stronger rivals and events.

export const DIFFICULTY_LEVELS = ['easy', 'normal', 'hard'] as const;
export type DifficultyLevel = (typeof DIFFICULTY_LEVELS)[number];

export const DEFAULT_DIFFICULTY: DifficultyLevel = 'normal';

export interface DifficultyLoanLimits {
  // Smallest single loan, whole dollars.
  minLoan: number;
  // Largest single loan, whole dollars.
  maxLoan: number;
  // Most total outstanding principal across active loans, whole dollars.
  maxDebt: number;
  // Most active loans at once.
  maxActiveLoans: number;
}

export interface DifficultyProfile {
  level: DifficultyLevel;
  name: string;
  description: string;
  startingMoney: number;
  loanLimits: DifficultyLoanLimits;
  rivalStrength: number;
  eventPressure: number;
}

export const DIFFICULTY_PROFILES: Readonly<Record<DifficultyLevel, DifficultyProfile>> = Object.freeze({
  easy: Object.freeze({
    level: 'easy',
    name: 'Easy',
    description: 'More starting cash, larger loans, weaker rivals and softer events.',
    startingMoney: 75_000,
    loanLimits: Object.freeze({
      minLoan: 500,
      maxLoan: 20_000,
      maxDebt: 50_000,
      maxActiveLoans: 5,
    }),
    rivalStrength: 0.75,
    eventPressure: 0.75,
  }),
  normal: Object.freeze({
    level: 'normal',
    name: 'Normal',
    description: 'The standard start: fair rivals, standard loans and standard events.',
    startingMoney: 50_000,
    loanLimits: Object.freeze({
      minLoan: 500,
      maxLoan: 10_000,
      maxDebt: 20_000,
      maxActiveLoans: 3,
    }),
    rivalStrength: 1,
    eventPressure: 1,
  }),
  hard: Object.freeze({
    level: 'hard',
    name: 'Hard',
    description: 'Less starting cash, tighter loans, stronger rivals and harsher events.',
    startingMoney: 25_000,
    loanLimits: Object.freeze({
      minLoan: 500,
      maxLoan: 5_000,
      maxDebt: 8_000,
      maxActiveLoans: 2,
    }),
    rivalStrength: 1.25,
    eventPressure: 1.25,
  }),
});

// Profiles in menu order: easy, normal, hard.
export const DIFFICULTY_PROFILE_LIST: readonly DifficultyProfile[] = Object.freeze(
  DIFFICULTY_LEVELS.map((level) => DIFFICULTY_PROFILES[level]),
);
