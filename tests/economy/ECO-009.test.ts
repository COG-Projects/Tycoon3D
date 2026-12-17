import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  DIFFICULTY_PROFILE_LIST,
  type DifficultyLevel,
} from '../../src/data/economy/difficulty';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { validateGameState } from '../../src/save';
import {
  applyDifficulty,
  getDifficulty,
  getDifficultyLoanLimits,
  getDifficultyLoanRules,
  getDifficultyProfile,
  getDifficultyStart,
  getEventPressure,
  getRivalStartingCash,
  getRivalStrength,
  isDifficultyLevel,
  listDifficultyProfiles,
  setDifficulty,
  validateDifficulty,
  validateDifficultyProfiles,
  type DifficultyStart,
} from '../../src/sim/economy/difficulty';
import { LOAN_RULES, borrowLoan, getLoans } from '../../src/sim/economy/loans';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

const SEED = 31337;

function plain(sim: Simulation): GameState {
  return JSON.parse(JSON.stringify(sim.state)) as GameState;
}

describe('ECO-009 difficulty settings', () => {
  test('difficulty profiles define easy, normal and hard start values', () => {
    expect(DIFFICULTY_LEVELS).toEqual(['easy', 'normal', 'hard']);
    expect(DEFAULT_DIFFICULTY).toBe('normal');
    expect(DIFFICULTY_PROFILE_LIST.map((profile) => profile.level)).toEqual(['easy', 'normal', 'hard']);
    expect(validateDifficultyProfiles()).toEqual([]);

    expect(isDifficultyLevel('easy')).toBe(true);
    expect(isDifficultyLevel('normal')).toBe(true);
    expect(isDifficultyLevel('hard')).toBe(true);
    expect(isDifficultyLevel('nightmare')).toBe(false);
    expect(isDifficultyLevel('')).toBe(false);
    expect(isDifficultyLevel(null)).toBe(false);
    expect(isDifficultyLevel(1)).toBe(false);

    // Normal matches the shared balance baseline.
    expect(DIFFICULTY_PROFILES.normal.startingMoney).toBe(SETTINGS.startingMoney);
    expect(DIFFICULTY_PROFILES.normal.loanLimits).toEqual({
      minLoan: LOAN_RULES.minLoan,
      maxLoan: LOAN_RULES.maxLoan,
      maxDebt: LOAN_RULES.maxDebt,
      maxActiveLoans: LOAN_RULES.maxActiveLoans,
    });
    expect(DIFFICULTY_PROFILES.normal.rivalStrength).toBe(1);
    expect(DIFFICULTY_PROFILES.normal.eventPressure).toBe(1);

    // Exact profile data for each level.
    expect(DIFFICULTY_PROFILES.easy).toEqual({
      level: 'easy',
      name: 'Easy',
      description: 'More starting cash, larger loans, weaker rivals and softer events.',
      startingMoney: 75_000,
      loanLimits: { minLoan: 500, maxLoan: 20_000, maxDebt: 50_000, maxActiveLoans: 5 },
      rivalStrength: 0.75,
      eventPressure: 0.75,
    });
    expect(DIFFICULTY_PROFILES.normal).toEqual({
      level: 'normal',
      name: 'Normal',
      description: 'The standard start: fair rivals, standard loans and standard events.',
      startingMoney: 50_000,
      loanLimits: { minLoan: 500, maxLoan: 10_000, maxDebt: 20_000, maxActiveLoans: 3 },
      rivalStrength: 1,
      eventPressure: 1,
    });
    expect(DIFFICULTY_PROFILES.hard).toEqual({
      level: 'hard',
      name: 'Hard',
      description: 'Less starting cash, tighter loans, stronger rivals and harsher events.',
      startingMoney: 25_000,
      loanLimits: { minLoan: 500, maxLoan: 5_000, maxDebt: 8_000, maxActiveLoans: 2 },
      rivalStrength: 1.25,
      eventPressure: 1.25,
    });
  });

  test('each difficulty start value changes cash, loan limits, rival strength and event pressure', () => {
    const expected: Record<DifficultyLevel, DifficultyStart> = {
      easy: {
        level: 'easy',
        name: 'Easy',
        startingMoney: 75_000,
        loanRules: {
          minLoan: 500,
          maxLoan: 20_000,
          maxDebt: 50_000,
          maxActiveLoans: 5,
          dailyInterestRate: 0.001,
        },
        rivalStrength: 0.75,
        rivalStartingCash: 37_500,
        eventPressure: 0.75,
      },
      normal: {
        level: 'normal',
        name: 'Normal',
        startingMoney: 50_000,
        loanRules: {
          minLoan: 500,
          maxLoan: 10_000,
          maxDebt: 20_000,
          maxActiveLoans: 3,
          dailyInterestRate: 0.001,
        },
        rivalStrength: 1,
        rivalStartingCash: 50_000,
        eventPressure: 1,
      },
      hard: {
        level: 'hard',
        name: 'Hard',
        startingMoney: 25_000,
        loanRules: {
          minLoan: 500,
          maxLoan: 5_000,
          maxDebt: 8_000,
          maxActiveLoans: 2,
          dailyInterestRate: 0.001,
        },
        rivalStrength: 1.25,
        rivalStartingCash: 62_500,
        eventPressure: 1.25,
      },
    };
    for (const level of DIFFICULTY_LEVELS) {
      expect(getDifficultyStart(level)).toEqual(expected[level]);
      expect(getDifficultyProfile(level)).toEqual(DIFFICULTY_PROFILES[level]);
      expect(getDifficultyLoanLimits(level)).toEqual(DIFFICULTY_PROFILES[level].loanLimits);
      expect(getDifficultyLoanRules(level)).toEqual(expected[level].loanRules);
      expect(getRivalStrength(level)).toBe(expected[level].rivalStrength);
      expect(getRivalStartingCash(level)).toBe(expected[level].rivalStartingCash);
      expect(getEventPressure(level)).toBe(expected[level].eventPressure);
    }

    // Defaults use normal.
    expect(getDifficultyStart()).toEqual(expected.normal);
    expect(getDifficultyProfile()).toEqual(DIFFICULTY_PROFILES.normal);
    expect(getDifficultyLoanLimits()).toEqual(DIFFICULTY_PROFILES.normal.loanLimits);
    expect(getDifficultyLoanRules()).toEqual(expected.normal.loanRules);
    expect(getRivalStrength()).toBe(1);
    expect(getRivalStartingCash()).toBe(50_000);
    expect(getEventPressure()).toBe(1);
    expect(listDifficultyProfiles()).toEqual([
      DIFFICULTY_PROFILES.easy,
      DIFFICULTY_PROFILES.normal,
      DIFFICULTY_PROFILES.hard,
    ]);

    // Easy is richer and softer than normal; hard is tighter and harsher.
    expect(expected.easy.startingMoney).toBeGreaterThan(expected.normal.startingMoney);
    expect(expected.hard.startingMoney).toBeLessThan(expected.normal.startingMoney);
    expect(expected.easy.loanRules.maxLoan).toBeGreaterThan(expected.normal.loanRules.maxLoan);
    expect(expected.hard.loanRules.maxLoan).toBeLessThan(expected.normal.loanRules.maxLoan);
    expect(expected.easy.loanRules.maxDebt).toBeGreaterThan(expected.normal.loanRules.maxDebt);
    expect(expected.hard.loanRules.maxDebt).toBeLessThan(expected.normal.loanRules.maxDebt);
    expect(expected.easy.loanRules.maxActiveLoans).toBeGreaterThan(expected.normal.loanRules.maxActiveLoans);
    expect(expected.hard.loanRules.maxActiveLoans).toBeLessThan(expected.normal.loanRules.maxActiveLoans);
    expect(expected.easy.rivalStrength).toBeLessThan(expected.normal.rivalStrength);
    expect(expected.hard.rivalStrength).toBeGreaterThan(expected.normal.rivalStrength);
    expect(expected.easy.eventPressure).toBeLessThan(expected.normal.eventPressure);
    expect(expected.hard.eventPressure).toBeGreaterThan(expected.normal.eventPressure);

    // Custom rival base cash scales by the level's strength and rounds to whole dollars.
    expect(getRivalStartingCash('easy', 40_000)).toBe(30_000);
    expect(getRivalStartingCash('normal', 40_000)).toBe(40_000);
    expect(getRivalStartingCash('hard', 40_000)).toBe(50_000);
    expect(getRivalStartingCash('hard', 10_001)).toBe(12_501);
    expect(getRivalStartingCash('easy', 0)).toBe(0);
    expect(() => getRivalStartingCash('easy', -1)).toThrow('Rival base cash must be a non-negative finite number.');
    expect(() => getRivalStartingCash('easy', Number.NaN)).toThrow(
      'Rival base cash must be a non-negative finite number.',
    );

    // Unknown levels are refused.
    for (const bad of ['nightmare', '', null, 3]) {
      expect(() => getDifficultyProfile(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => getDifficultyStart(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => getDifficultyLoanRules(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => getRivalStrength(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
      expect(() => getEventPressure(bad)).toThrow(`Unknown difficulty: ${String(bad)}.`);
    }

    // Returned profiles, limits and rules are fresh copies: changing them cannot change data.
    const profile = getDifficultyProfile('easy');
    profile.startingMoney = 1;
    profile.loanLimits.maxLoan = 1;
    expect(getDifficultyProfile('easy').startingMoney).toBe(75_000);
    expect(getDifficultyProfile('easy').loanLimits.maxLoan).toBe(20_000);
    const limits = getDifficultyLoanLimits('hard');
    limits.maxDebt = 1;
    expect(getDifficultyLoanLimits('hard').maxDebt).toBe(8_000);
    const rules = getDifficultyLoanRules('normal');
    rules.maxLoan = 1;
    expect(getDifficultyLoanRules('normal').maxLoan).toBe(10_000);
    const list = listDifficultyProfiles();
    list[0].startingMoney = 1;
    expect(listDifficultyProfiles()[0].startingMoney).toBe(75_000);
    const start = getDifficultyStart('hard');
    start.loanRules.maxDebt = 1;
    expect(getDifficultyStart('hard').loanRules.maxDebt).toBe(8_000);
  });

  test('difficulty never changes rules, costs or vehicle stats', () => {
    const vehiclesBefore = JSON.stringify(STAGE1_VEHICLE_TYPES);
    const settingsBefore = JSON.stringify(SETTINGS);
    const loanRulesBefore = JSON.stringify(LOAN_RULES);
    const interestRate = LOAN_RULES.dailyInterestRate;

    for (const level of DIFFICULTY_LEVELS) {
      const start = getDifficultyStart(level);
      // Only loan limits move; the daily interest rate is the shared ECO-002 rate.
      expect(start.loanRules.dailyInterestRate).toBe(interestRate);
      expect(Object.keys(start.loanRules).sort()).toEqual([
        'dailyInterestRate',
        'maxActiveLoans',
        'maxDebt',
        'maxLoan',
        'minLoan',
      ]);
      // Start values carry no cost or vehicle stat fields.
      expect(Object.keys(start).sort()).toEqual([
        'eventPressure',
        'level',
        'loanRules',
        'name',
        'rivalStartingCash',
        'rivalStrength',
        'startingMoney',
      ]);
      // Rival strength and event pressure are multipliers, not free money or hidden bonuses.
      expect(start.rivalStrength).toBeGreaterThan(0);
      expect(start.eventPressure).toBeGreaterThanOrEqual(0);
    }

    // Applying difficulty to a new game changes only cash and the difficulty field.
    for (const level of DIFFICULTY_LEVELS) {
      const sim = Simulation.newGame(SEED);
      const state = sim.state;
      const before = JSON.parse(JSON.stringify(state)) as Record<string, any>;
      const result = applyDifficulty(state, level);
      expect(result.ok).toBe(true);
      expect(result.error).toBeUndefined();
      expect(result.level).toBe(level);
      expect(result.start).toEqual(getDifficultyStart(level));
      expect(result.profile).toEqual(DIFFICULTY_PROFILES[level]);
      expect(state.money).toBe(getDifficultyStart(level).startingMoney);
      expect(state.company.cash).toBe(getDifficultyStart(level).startingMoney);
      const after = JSON.parse(JSON.stringify(state)) as Record<string, any>;
      expect(after.difficulty).toBe(level);
      expect(after.money).toBe(getDifficultyStart(level).startingMoney);
      expect(after.company.cash).toBe(getDifficultyStart(level).startingMoney);
      // Everything else is identical: map, industries, towns, unlocks, rules and fleet.
      after.money = before.money;
      after.company.cash = before.money;
      delete after.difficulty;
      expect(after).toEqual(before);
      // Vehicle types and settings are untouched.
      expect(JSON.stringify(STAGE1_VEHICLE_TYPES)).toBe(vehiclesBefore);
      expect(JSON.stringify(SETTINGS)).toBe(settingsBefore);
      expect(JSON.stringify(LOAN_RULES)).toBe(loanRulesBefore);
      // The state still passes save validation with the extra difficulty field.
      expect(validateGameState(plain(sim))).not.toBeNull();
    }
  });

  test('difficulty is stored on the state, round-trips saves and refuses bad input', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    expect(getDifficulty(state)).toBe('normal');
    expect(validateDifficulty(state)).toEqual([]);
    expect((state as GameState & { difficulty?: unknown }).difficulty).toBeUndefined();

    // setDifficulty stores the level and applies the level's starting cash on a new game.
    const before = JSON.parse(JSON.stringify(state)) as Record<string, any>;
    const set = setDifficulty(state, 'hard');
    expect(set.ok).toBe(true);
    expect(set.error).toBeUndefined();
    expect(set.level).toBe('hard');
    expect(set.profile).toEqual(DIFFICULTY_PROFILES.hard);
    expect(set.start).toEqual(getDifficultyStart('hard'));
    expect(getDifficulty(state)).toBe('hard');
    expect(validateDifficulty(state)).toEqual([]);
    expect(state.money).toBe(25_000);
    expect(state.company.cash).toBe(25_000);
    const afterSet = JSON.parse(JSON.stringify(state)) as Record<string, any>;
    expect(afterSet.difficulty).toBe('hard');
    expect(afterSet.money).toBe(25_000);
    expect(afterSet.company.cash).toBe(25_000);
    // Only cash and the difficulty field moved; the rest of the state is unchanged.
    afterSet.money = before.money;
    afterSet.company.cash = before.money;
    delete afterSet.difficulty;
    expect(afterSet).toEqual(before);

    // The choice survives a JSON save round trip.
    const saved = plain(sim);
    expect(validateGameState(saved)).not.toBeNull();
    const reloaded = validateGameState(saved)!;
    expect(getDifficulty(reloaded)).toBe('hard');
    expect((reloaded as GameState & { difficulty?: unknown }).difficulty).toBe('hard');
    expect(validateDifficulty(reloaded)).toEqual([]);

    // applyDifficulty sets the starting cash and the level on a new game.
    const gameSim = Simulation.newGame(SEED);
    const game = gameSim.state;
    const applied = applyDifficulty(game, 'easy');
    expect(applied.ok).toBe(true);
    expect(game.money).toBe(75_000);
    expect(game.company.cash).toBe(75_000);
    expect(getDifficulty(game)).toBe('easy');
    expect(validateGameState(plain(gameSim))).not.toBeNull();

    // Changing the level on a new game keeps the start cash consistent with the level.
    expect(setDifficulty(game, 'easy').ok).toBe(true);
    expect(game.money).toBe(75_000);
    expect(game.company.cash).toBe(75_000);
    expect(getDifficulty(game)).toBe('easy');
    expect(applyDifficulty(game, 'hard').ok).toBe(true);
    expect(game.money).toBe(25_000);
    expect(game.company.cash).toBe(25_000);
    expect(getDifficulty(game)).toBe('hard');

    // Bad levels and bad states are refused without changes.
    const snapshot = JSON.stringify(game);
    expect(setDifficulty(game, 'nightmare')).toEqual({ ok: false, error: 'Unknown difficulty: nightmare.' });
    expect(setDifficulty(game, null)).toEqual({ ok: false, error: 'Unknown difficulty: null.' });
    expect(setDifficulty(null as unknown as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game state must be an object.',
    });
    expect(applyDifficulty(game, 'nightmare')).toEqual({ ok: false, error: 'Unknown difficulty: nightmare.' });
    expect(applyDifficulty(null as unknown as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game state must be an object.',
    });
    expect(JSON.stringify(game)).toBe(snapshot);

    // A game with progress cannot change difficulty or reset its cash.
    const started = Simulation.newGame(SEED);
    started.state.day = 1;
    const startedBefore = JSON.stringify(started.state);
    expect(applyDifficulty(started.state, 'easy')).toEqual({
      ok: false,
      error: 'Difficulty can only be applied to a new game.',
    });
    expect(setDifficulty(started.state, 'easy')).toEqual({
      ok: false,
      error: 'Difficulty can only be applied to a new game.',
    });
    expect(JSON.stringify(started.state)).toBe(startedBefore);
    expect(getDifficulty(started.state)).toBe('normal');

    const ledgerSim = Simulation.newGame(SEED);
    ledgerSim.state.ledger.push({ id: 1, day: 0, category: 'vehicle_purchase', amount: -1, refId: null, note: 'x' });
    expect(applyDifficulty(ledgerSim.state, 'easy')).toEqual({
      ok: false,
      error: 'Difficulty can only be applied to a new game.',
    });
    expect(ledgerSim.state.money).toBe(SETTINGS.startingMoney);

    // Corrupt cash or company fields are refused.
    const badMoney = plain(sim) as unknown as Record<string, any>;
    badMoney.money = Number.NaN;
    expect(applyDifficulty(badMoney as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game cash must be a finite number.',
    });
    const badCompany = plain(sim) as unknown as Record<string, any>;
    badCompany.company = null;
    expect(applyDifficulty(badCompany as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game company cash must be a finite number.',
    });
    const badCash = plain(sim) as unknown as Record<string, any>;
    badCash.company.cash = 'lots';
    expect(applyDifficulty(badCash as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game company cash must be a finite number.',
    });
    const noDay = plain(sim) as unknown as Record<string, any>;
    delete noDay.day;
    expect(applyDifficulty(noDay as GameState, 'easy')).toEqual({
      ok: false,
      error: 'Game day must be a non-negative integer.',
    });

    // validateDifficulty and getDifficulty report corrupt stored values.
    expect(validateDifficulty(null)).toEqual(['Game state must be an object.']);
    expect(validateDifficulty({})).toEqual([]);
    expect(validateDifficulty({ difficulty: 'normal' })).toEqual([]);
    expect(validateDifficulty({ difficulty: 'nightmare' })).toEqual(['Unknown difficulty: nightmare.']);
    expect(validateDifficulty({ difficulty: 3 })).toEqual(['Unknown difficulty: 3.']);
    expect(() => getDifficulty({ difficulty: 'nightmare' } as unknown as GameState)).toThrow(
      'Unknown difficulty: nightmare.',
    );
    expect(() => getDifficulty(null as unknown as GameState)).toThrow('Game state must be an object.');
  });

  test('difficulty loan limits apply to ECO-002 loans while the interest rate stays shared', () => {
    // Easy: borrow $20,000 in one loan, up to 5 active loans and $50,000 total debt.
    const easySim = Simulation.newGame(SEED);
    const easy = easySim.state;
    expect(applyDifficulty(easy, 'easy').ok).toBe(true);
    const easyRules = getDifficultyLoanRules('easy');
    const easyFirst = borrowLoan(easy, { amount: 20_000 }, { rules: easyRules });
    expect(easyFirst.ok).toBe(true);
    expect(easyFirst.loan!.dailyRate).toBe(LOAN_RULES.dailyInterestRate);
    expect(easy.money).toBe(75_000 + 20_000);
    expect(borrowLoan(easy, { amount: 20_001 }, { rules: easyRules })).toEqual({
      ok: false,
      error: 'Loan amount can be at most $20000.',
    });
    expect(borrowLoan(easy, { amount: 20_000 }, { rules: easyRules }).ok).toBe(true);
    expect(borrowLoan(easy, { amount: 10_000 }, { rules: easyRules }).ok).toBe(true);
    expect(borrowLoan(easy, { amount: 1_000 }, { rules: easyRules })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $50000.',
    });
    expect(getLoans(easy).length).toBe(3);

    // Normal: borrow $10,000 max and $20,000 total debt.
    const normalSim = Simulation.newGame(SEED);
    const normal = normalSim.state;
    expect(applyDifficulty(normal, 'normal').ok).toBe(true);
    const normalRules = getDifficultyLoanRules('normal');
    expect(normalRules).toEqual(LOAN_RULES);
    expect(borrowLoan(normal, { amount: 10_001 }, { rules: normalRules })).toEqual({
      ok: false,
      error: 'Loan amount can be at most $10000.',
    });
    expect(borrowLoan(normal, { amount: 10_000 }, { rules: normalRules }).ok).toBe(true);
    expect(borrowLoan(normal, { amount: 10_000 }, { rules: normalRules }).ok).toBe(true);
    expect(borrowLoan(normal, { amount: 500 }, { rules: normalRules })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $20000.',
    });
    expect(normal.money).toBe(50_000 + 20_000);

    // Normal: at most 3 active loans.
    const normalActiveSim = Simulation.newGame(SEED);
    const normalActive = normalActiveSim.state;
    expect(applyDifficulty(normalActive, 'normal').ok).toBe(true);
    expect(borrowLoan(normalActive, { amount: 10_000 }, { rules: normalRules }).ok).toBe(true);
    expect(borrowLoan(normalActive, { amount: 5_000 }, { rules: normalRules }).ok).toBe(true);
    expect(borrowLoan(normalActive, { amount: 5_000 }, { rules: normalRules }).ok).toBe(true);
    expect(borrowLoan(normalActive, { amount: 500 }, { rules: normalRules })).toEqual({
      ok: false,
      error: 'You can have at most 3 active loans.',
    });

    // Hard: borrow $5,000 max, $8,000 total debt and 2 active loans.
    const hardSim = Simulation.newGame(SEED);
    const hard = hardSim.state;
    expect(applyDifficulty(hard, 'hard').ok).toBe(true);
    const hardRules = getDifficultyLoanRules('hard');
    expect(borrowLoan(hard, { amount: 5_001 }, { rules: hardRules })).toEqual({
      ok: false,
      error: 'Loan amount can be at most $5000.',
    });
    expect(borrowLoan(hard, { amount: 5_000 }, { rules: hardRules }).ok).toBe(true);
    expect(borrowLoan(hard, { amount: 5_000 }, { rules: hardRules })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $8000.',
    });
    expect(borrowLoan(hard, { amount: 3_000 }, { rules: hardRules }).ok).toBe(true);
    expect(borrowLoan(hard, { amount: 500 }, { rules: hardRules })).toEqual({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    expect(hard.money).toBe(25_000 + 8_000);
    expect(getLoans(hard).every((loan) => loan.dailyRate === LOAN_RULES.dailyInterestRate)).toBe(true);
    expect(validateGameState(plain(hardSim))).not.toBeNull();
  });
});
