import { describe, expect, test } from 'bun:test';
import { validateGameState } from '../../src/save';
import { SETTINGS } from '../../src/data/settings';
import {
  LOAN_RULES,
  accrueDailyInterest,
  accrueLiveLoanInterest,
  activateLiveLoans,
  areLiveLoansActive,
  borrowLoan,
  checkBorrowLoan,
  checkRepayLoan,
  getActiveLoans,
  getDailyInterest,
  getLoan,
  getLoanRulesForState,
  getLoanTotals,
  getLoans,
  getTotalDebt,
  repayLoan,
  validateLoans,
  type BorrowLoanRequest,
  type Loan,
  type LoanRules,
  type RepayLoanRequest,
} from '../../src/sim/economy/loans';
import { applyDifficulty } from '../../src/sim/economy/difficulty';
import { ledgerTotals, reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

const SEED = 31337;
const OPENING = SETTINGS.startingMoney;

type PlainState = GameState & { loans?: unknown };

function plain(sim: Simulation): PlainState {
  return JSON.parse(JSON.stringify(sim.state)) as PlainState;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function freshSim(): Simulation {
  return Simulation.newGame(SEED);
}

// Advance one whole game day through the real simulation ticks.
function tickDay(sim: Simulation): void {
  const startDay = sim.state.day;
  for (let i = 0; i < SETTINGS.ticksPerDay; i++) sim.tick();
  expect(sim.state.day).toBe(startDay + 1);
}

function borrowOk(
  state: GameState,
  amount: number,
  options?: { rules?: Partial<LoanRules> },
): Loan {
  const result = borrowLoan(state, { amount }, options);
  expect(result.ok).toBe(true);
  expect(result.error).toBeUndefined();
  expect(result.loan).toBeDefined();
  return result.loan!;
}

describe('ECO-002 loans and daily interest', () => {
  test('loan rules and daily interest helpers have stable defaults', () => {
    expect(LOAN_RULES).toEqual({
      minLoan: 500,
      maxLoan: 10_000,
      maxDebt: 20_000,
      maxActiveLoans: 3,
      dailyInterestRate: 0.001,
    });
    expect(getDailyInterest(10_000, 0.001)).toBe(10);
    expect(getDailyInterest(1_000, 0.001)).toBe(1);
    expect(getDailyInterest(500, 0.001)).toBe(1);
    expect(getDailyInterest(100, 0.001)).toBe(1);
    expect(getDailyInterest(2_500, 0.001)).toBe(3);
    expect(getDailyInterest(750, 0.01)).toBe(8);
    expect(getDailyInterest(0, 0.001)).toBe(0);
    expect(getDailyInterest(-500, 0.01)).toBe(0);
    expect(getDailyInterest(1_000, 0)).toBe(0);
    expect(getDailyInterest(1_000, -0.01)).toBe(0);
    expect(getDailyInterest(1_000, Number.NaN)).toBe(0);
    expect(getDailyInterest(Number.NaN, 0.01)).toBe(0);
    expect(getDailyInterest(Number.POSITIVE_INFINITY, 0.01)).toBe(0);
  });

  test('borrowLoan adds cash and a loan_received ledger entry and mirrors company.debt', () => {
    const sim = freshSim();
    const state = sim.state;
    expect(state.money).toBe(OPENING);
    expect(state.company.debt).toBe(0);
    expect(state.ledger).toEqual([]);
    expect(getLoans(state)).toEqual([]);
    expect(getTotalDebt(state)).toBe(0);
    expect(getActiveLoans(state)).toEqual([]);

    const beforeNextId = state.nextId;
    // Checking a borrow previews the amount and changes nothing.
    expect(checkBorrowLoan(state, { amount: 5_000 })).toEqual({ ok: true, amount: 5_000 });
    expect(state.money).toBe(OPENING);
    expect(state.nextId).toBe(beforeNextId);
    expect(state.ledger).toEqual([]);
    expect(state.company.debt).toBe(0);
    expect(getLoans(state)).toEqual([]);

    const result = borrowLoan(state, { amount: 5_000 });
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.amount).toBe(5_000);
    const loan = result.loan!;
    expect(loan).toEqual({
      id: beforeNextId,
      principal: 5_000,
      balance: 5_000,
      dailyRate: 0.001,
      takenDay: 0,
      lastInterestDay: 0,
      interestPaid: 0,
      principalRepaid: 0,
      status: 'active',
      closedDay: null,
    });
    // The loan and its ledger line both take IDs from GameState.nextId.
    expect(state.nextId).toBe(beforeNextId + 2);
    expect(state.money).toBe(OPENING + 5_000);
    expect(state.ledger).toEqual([
      {
        id: beforeNextId + 1,
        day: 0,
        category: 'loan_received',
        amount: 5_000,
        refId: loan.id,
        note: 'Loan received',
      },
    ]);
    expect(result.entry).toBe(state.ledger[0]);
    expect(state.company.debt).toBe(5_000);
    expect(getTotalDebt(state)).toBe(5_000);
    expect(getLoans(state)).toEqual([loan]);
    expect(getLoans(state)[0]).toBe(loan);
    expect(getLoan(state, loan.id)).toBe(loan);
    expect(getLoan(state, 0)).toBeNull();
    expect(getLoan(state, 999_999)).toBeNull();
    expect(getActiveLoans(state)).toEqual([loan]);

    // A second loan with a custom note is another active loan on top of the first.
    const second = borrowLoan(state, { amount: 700, note: 'Bridge loan' });
    expect(second.ok).toBe(true);
    expect(second.loan!.id).toBe(beforeNextId + 2);
    expect(second.entry).toEqual({
      id: beforeNextId + 3,
      day: 0,
      category: 'loan_received',
      amount: 700,
      refId: second.loan!.id,
      note: 'Bridge loan',
    });
    expect(state.money).toBe(OPENING + 5_700);
    expect(state.company.debt).toBe(5_700);
    expect(getLoans(state).length).toBe(2);
    expect(getLoanTotals(state)).toEqual({
      activeCount: 2,
      paidCount: 0,
      principalBorrowed: 5_700,
      principalOutstanding: 5_700,
      principalRepaid: 0,
      interestPaid: 0,
    });
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 2,
      income: 5_700,
      expenses: 0,
      net: 5_700,
    });
    expect(reconcileCash(state.ledger, OPENING, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateLoans(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('borrowLoan rejects amounts, notes and rules outside the loan limits', () => {
    const sim = freshSim();
    const state = sim.state;
    const before = JSON.stringify(state);
    const beforeNextId = state.nextId;

    const badRequests: Array<[unknown, string]> = [
      [null, 'Loan request must be an object.'],
      [42, 'Loan request must be an object.'],
      [[], 'Loan request must be an object.'],
      [{}, 'Loan amount must be a whole number of dollars.'],
      [{ amount: '1000' }, 'Loan amount must be a whole number of dollars.'],
      [{ amount: 999.5 }, 'Loan amount must be a whole number of dollars.'],
      [{ amount: Number.NaN }, 'Loan amount must be a whole number of dollars.'],
      [{ amount: Number.POSITIVE_INFINITY }, 'Loan amount must be a whole number of dollars.'],
      [{ amount: 0 }, 'Loan amount must be at least $500.'],
      [{ amount: -100 }, 'Loan amount must be at least $500.'],
      [{ amount: 499 }, 'Loan amount must be at least $500.'],
      [{ amount: 10_001 }, 'Loan amount can be at most $10000.'],
      [{ amount: 1_000, note: 42 }, 'Ledger note must be a string.'],
      [{ amount: 1_000, note: 'x'.repeat(201) }, 'Ledger note must be 200 characters or fewer.'],
    ];
    for (const [request, error] of badRequests) {
      const checked = checkBorrowLoan(state, request as BorrowLoanRequest);
      expect(checked.ok).toBe(false);
      expect(checked.error).toBe(error);
      expect(checked.loan).toBeUndefined();
      expect(checked.entry).toBeUndefined();
      const borrowed = borrowLoan(state, request as BorrowLoanRequest);
      expect(borrowed.ok).toBe(false);
      expect(borrowed.error).toBe(error);
    }
    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(beforeNextId);
    expect(state.money).toBe(OPENING);
    expect(state.ledger).toEqual([]);
    expect(state.company.debt).toBe(0);
    expect('loans' in state).toBe(false);

    // Boundary amounts are accepted.
    const low = borrowLoan(state, { amount: 500 });
    expect(low.ok).toBe(true);
    expect(low.loan!.principal).toBe(500);
    const high = borrowLoan(state, { amount: 10_000 });
    expect(high.ok).toBe(true);
    expect(high.loan!.principal).toBe(10_000);
    expect(state.company.debt).toBe(10_500);
    expect(state.money).toBe(OPENING + 10_500);

    // Invalid rule overrides fail before any change.
    const beforeRules = JSON.stringify(state);
    const badRules: Array<[unknown, string]> = [
      [null, 'Loan rules must be an object.'],
      ['rules', 'Loan rules must be an object.'],
      [{ minLoan: 0 }, 'Loan rules minLoan must be a positive whole number.'],
      [{ minLoan: 10.5 }, 'Loan rules minLoan must be a positive whole number.'],
      [{ maxLoan: 100 }, 'Loan rules maxLoan must be a whole number of at least minLoan.'],
      [{ maxDebt: -1 }, 'Loan rules maxDebt must be a non-negative whole number.'],
      [{ maxActiveLoans: 0 }, 'Loan rules maxActiveLoans must be a positive whole number.'],
      [{ dailyInterestRate: 2 }, 'Loan rules dailyInterestRate must be between 0 and 1.'],
      [{ dailyInterestRate: -0.01 }, 'Loan rules dailyInterestRate must be between 0 and 1.'],
      [{ dailyInterestRate: Number.NaN }, 'Loan rules dailyInterestRate must be between 0 and 1.'],
    ];
    for (const [rules, error] of badRules) {
      const request: BorrowLoanRequest = { amount: 600 };
      const options = { rules: rules as Partial<LoanRules> };
      expect(checkBorrowLoan(state, request, options)).toEqual({ ok: false, error });
      expect(borrowLoan(state, request, options)).toEqual({ ok: false, error });
    }
    expect(JSON.stringify(state)).toBe(beforeRules);
    expect(state.nextId).toBe(beforeNextId + 4);
  });

  test('borrowLoan enforces the total debt limit and the active loan limit', () => {
    const sim = freshSim();
    const state = sim.state;
    const first = borrowOk(state, 10_000);
    const second = borrowOk(state, 10_000);
    expect(state.company.debt).toBe(20_000);
    expect(getActiveLoans(state).length).toBe(2);
    expect(state.money).toBe(OPENING + 20_000);
    const before = JSON.stringify(state);
    const nextIdBefore = state.nextId;

    // Total debt limit: $20,000 outstanding cannot grow.
    for (const amount of [500, 1_000, 10_000]) {
      expect(checkBorrowLoan(state, { amount })).toEqual({
        ok: false,
        error: 'Total debt cannot pass $20000.',
      });
      expect(borrowLoan(state, { amount })).toEqual({
        ok: false,
        error: 'Total debt cannot pass $20000.',
      });
    }
    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);
    expect(state.ledger.length).toBe(2);
    expect(state.company.debt).toBe(20_000);

    // Repaying principal frees debt room for another loan.
    expect(repayLoan(state, { loanId: first.id, amount: 4_000 }).ok).toBe(true);
    expect(state.company.debt).toBe(16_000);
    const third = borrowOk(state, 4_000);
    expect(third.id).toBeGreaterThan(second.id);
    expect(state.company.debt).toBe(20_000);
    expect(getActiveLoans(state).length).toBe(3);
    expect(state.money).toBe(OPENING + 20_000);
    expect(state.ledger.length).toBe(4);

    // Active loan count limit: three active loans block a fourth even if debt fits.
    const beforeFourth = JSON.stringify(state);
    expect(checkBorrowLoan(state, { amount: 500 })).toEqual({
      ok: false,
      error: 'You can have at most 3 active loans.',
    });
    expect(borrowLoan(state, { amount: 500 })).toEqual({
      ok: false,
      error: 'You can have at most 3 active loans.',
    });
    expect(JSON.stringify(state)).toBe(beforeFourth);
    expect(getActiveLoans(state).length).toBe(3);

    // Paid loans no longer count against the active limit or debt.
    expect(repayLoan(state, { loanId: second.id, amount: 10_000 }).ok).toBe(true);
    expect(state.company.debt).toBe(10_000);
    expect(getActiveLoans(state).length).toBe(2);
    const fourth = borrowOk(state, 10_000);
    expect(fourth.id).toBeGreaterThan(third.id);
    expect(getActiveLoans(state).length).toBe(3);
    expect(state.company.debt).toBe(20_000);
    expect(getLoanTotals(state)).toEqual({
      activeCount: 3,
      paidCount: 1,
      principalBorrowed: 34_000,
      principalOutstanding: 20_000,
      principalRepaid: 14_000,
      interestPaid: 0,
    });
    expect(validateLoans(state)).toEqual([]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // Custom rules change the limits and the stored rate.
    const small = freshSim();
    const rules = {
      minLoan: 100,
      maxLoan: 1_000,
      maxDebt: 100_000,
      maxActiveLoans: 2,
      dailyInterestRate: 0.02,
    };
    expect(checkBorrowLoan(small.state, { amount: 99 }, { rules })).toEqual({
      ok: false,
      error: 'Loan amount must be at least $100.',
    });
    expect(checkBorrowLoan(small.state, { amount: 1_001 }, { rules })).toEqual({
      ok: false,
      error: 'Loan amount can be at most $1000.',
    });
    const a = borrowOk(small.state, 100, { rules });
    const b = borrowOk(small.state, 1_000, { rules });
    expect(a.dailyRate).toBe(0.02);
    expect(b.dailyRate).toBe(0.02);
    expect(borrowLoan(small.state, { amount: 200 }, { rules })).toEqual({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    expect(checkBorrowLoan(small.state, { amount: 200 }, { rules })).toEqual({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    expect(small.state.company.debt).toBe(1_100);
    expect(small.state.money).toBe(OPENING + 1_100);
    expect(validateLoans(small.state)).toEqual([]);
  });

  test('repayLoan takes cash, appends loan_repayment entries and closes paid loans', () => {
    const sim = freshSim();
    const state = sim.state;
    const loan = borrowOk(state, 5_000);
    expect(state.money).toBe(OPENING + 5_000);
    const ledgerAfterBorrow = state.ledger.length;
    const nextIdAfterBorrow = state.nextId;

    // Checking a repayment previews the amount and changes nothing.
    expect(checkRepayLoan(state, { loanId: loan.id, amount: 2_000 })).toEqual({
      ok: true,
      amount: 2_000,
    });
    expect(state.money).toBe(OPENING + 5_000);
    expect(loan.balance).toBe(5_000);
    expect(state.ledger.length).toBe(ledgerAfterBorrow);
    expect(state.nextId).toBe(nextIdAfterBorrow);

    const first = repayLoan(state, { loanId: loan.id, amount: 2_000, note: 'First payment' });
    expect(first.ok).toBe(true);
    expect(first.amount).toBe(2_000);
    expect(first.loan).toBe(loan);
    expect(loan.balance).toBe(3_000);
    expect(loan.principalRepaid).toBe(2_000);
    expect(loan.status).toBe('active');
    expect(loan.closedDay).toBeNull();
    expect(loan.interestPaid).toBe(0);
    expect(state.money).toBe(OPENING + 3_000);
    expect(state.ledger.length).toBe(ledgerAfterBorrow + 1);
    expect(state.ledger[state.ledger.length - 1]).toEqual({
      id: first.entry!.id,
      day: 0,
      category: 'loan_repayment',
      amount: -2_000,
      refId: loan.id,
      note: 'First payment',
    });
    expect(first.entry).toBe(state.ledger[state.ledger.length - 1]);
    expect(state.company.debt).toBe(3_000);
    expect(getTotalDebt(state)).toBe(3_000);
    expect(getActiveLoans(state).length).toBe(1);

    // Final repayment on a later day closes the loan and keeps it as history.
    state.day = 1;
    const final = repayLoan(state, { loanId: loan.id, amount: 3_000 });
    expect(final.ok).toBe(true);
    expect(loan.balance).toBe(0);
    expect(loan.principalRepaid).toBe(5_000);
    expect(loan.status).toBe('paid');
    expect(loan.closedDay).toBe(1);
    expect(state.money).toBe(OPENING);
    expect(state.ledger[state.ledger.length - 1]).toEqual({
      id: final.entry!.id,
      day: 1,
      category: 'loan_repayment',
      amount: -3_000,
      refId: loan.id,
      note: 'Loan repayment',
    });
    expect(state.company.debt).toBe(0);
    expect(getTotalDebt(state)).toBe(0);
    expect(getActiveLoans(state)).toEqual([]);
    expect(getLoans(state)).toEqual([loan]);
    expect(getLoan(state, loan.id)).toBe(loan);
    expect(getLoanTotals(state)).toEqual({
      activeCount: 0,
      paidCount: 1,
      principalBorrowed: 5_000,
      principalOutstanding: 0,
      principalRepaid: 5_000,
      interestPaid: 0,
    });
    expect(state.nextId).toBe(final.entry!.id + 1);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 3,
      income: 5_000,
      expenses: 5_000,
      net: 0,
    });
    expect(reconcileCash(state.ledger, OPENING, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateLoans(state)).toEqual([]);

    // A paid loan cannot be repaid again.
    const before = JSON.stringify(state);
    expect(repayLoan(state, { loanId: loan.id, amount: 1 })).toEqual({
      ok: false,
      error: `Loan ${loan.id} is already paid off.`,
    });
    expect(checkRepayLoan(state, { loanId: loan.id, amount: 1 })).toEqual({
      ok: false,
      error: `Loan ${loan.id} is already paid off.`,
    });
    expect(JSON.stringify(state)).toBe(before);
  });

  test('repayLoan rejects bad requests, overpayment and short cash without changing state', () => {
    const sim = freshSim();
    const state = sim.state;
    const loan = borrowOk(state, 5_000);
    const before = JSON.stringify(state);
    const nextIdBefore = state.nextId;

    const badRequests: Array<[unknown, string]> = [
      [null, 'Loan repayment request must be an object.'],
      [42, 'Loan repayment request must be an object.'],
      [{}, 'Loan ID must be a positive integer.'],
      [{ loanId: 0, amount: 100 }, 'Loan ID must be a positive integer.'],
      [{ loanId: 1.5, amount: 100 }, 'Loan ID must be a positive integer.'],
      [{ loanId: '1', amount: 100 }, 'Loan ID must be a positive integer.'],
      [{ loanId: 999, amount: 100 }, 'Unknown loan: 999.'],
      [{ loanId: loan.id, amount: '100' }, 'Repayment amount must be a whole number of dollars.'],
      [{ loanId: loan.id, amount: 100.5 }, 'Repayment amount must be a whole number of dollars.'],
      [{ loanId: loan.id, amount: Number.NaN }, 'Repayment amount must be a whole number of dollars.'],
      [{ loanId: loan.id, amount: 0 }, 'Repayment amount must be at least $1.'],
      [{ loanId: loan.id, amount: -50 }, 'Repayment amount must be at least $1.'],
      [{ loanId: loan.id, amount: 5_001 }, 'Repayment cannot exceed the remaining balance of $5000.'],
      [{ loanId: loan.id, amount: 100, note: 7 }, 'Ledger note must be a string.'],
      [{ loanId: loan.id, amount: 100, note: 'y'.repeat(201) }, 'Ledger note must be 200 characters or fewer.'],
    ];
    for (const [request, error] of badRequests) {
      expect(checkRepayLoan(state, request as RepayLoanRequest)).toEqual({ ok: false, error });
      expect(repayLoan(state, request as RepayLoanRequest)).toEqual({ ok: false, error });
    }
    expect(JSON.stringify(state)).toBe(before);
    expect(state.nextId).toBe(nextIdBefore);
    expect(state.money).toBe(OPENING + 5_000);
    expect(loan.balance).toBe(5_000);
    expect(state.ledger.length).toBe(1);

    // Not enough cash: the repayment needs the full amount in cash.
    state.money = 150;
    const short = JSON.stringify(state);
    expect(checkRepayLoan(state, { loanId: loan.id, amount: 200 })).toEqual({
      ok: false,
      error: 'Not enough money to repay $200.',
    });
    expect(repayLoan(state, { loanId: loan.id, amount: 200 })).toEqual({
      ok: false,
      error: 'Not enough money to repay $200.',
    });
    expect(JSON.stringify(state)).toBe(short);
    expect(loan.balance).toBe(5_000);
    expect(state.company.debt).toBe(5_000);
    expect(state.ledger.length).toBe(1);
    expect(state.nextId).toBe(nextIdBefore);

    // Cash equal to the repayment amount is enough.
    state.money = 100;
    const exact = repayLoan(state, { loanId: loan.id, amount: 100 });
    expect(exact.ok).toBe(true);
    expect(state.money).toBe(0);
    expect(loan.balance).toBe(4_900);
    expect(loan.principalRepaid).toBe(100);
    expect(state.company.debt).toBe(4_900);
    expect(state.ledger.length).toBe(2);
    expect(state.ledger[1]).toEqual({
      id: nextIdBefore,
      day: 0,
      category: 'loan_repayment',
      amount: -100,
      refId: loan.id,
      note: 'Loan repayment',
    });
    expect(validateLoans(state)).toEqual([]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // After cash returns, the rest can still be repaid.
    state.money = 10_000;
    expect(repayLoan(state, { loanId: loan.id, amount: 4_900 }).ok).toBe(true);
    expect(loan.status).toBe('paid');
    expect(state.company.debt).toBe(0);
    expect(state.money).toBe(5_100);
  });

  test('accrueDailyInterest charges each active loan once per game day', () => {
    const sim = freshSim();
    const state = sim.state;
    const big = borrowOk(state, 10_000);
    const small = borrowOk(state, 500);
    expect(state.money).toBe(OPENING + 10_500);
    expect(state.ledger.length).toBe(2);
    expect(state.company.debt).toBe(10_500);

    // Nothing accrues before a game day passes.
    const dayZero = accrueDailyInterest(state);
    expect(dayZero).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(state.money).toBe(OPENING + 10_500);
    expect(state.ledger.length).toBe(2);

    // Let the real simulation tick one full day: day 0 -> 1.
    tickDay(sim);
    expect(state.day).toBe(1);
    expect(state.ledger.length).toBe(2);
    expect(state.money).toBe(OPENING + 10_500);

    const dayOne = accrueDailyInterest(state);
    expect(dayOne.charges).toEqual([
      { loanId: big.id, days: 1, amount: 10 },
      { loanId: small.id, days: 1, amount: 1 },
    ]);
    expect(dayOne.totalInterest).toBe(11);
    expect(dayOne.entries.length).toBe(2);
    expect(dayOne.entries[0]).toBe(state.ledger[2]);
    expect(dayOne.entries[1]).toBe(state.ledger[3]);
    expect(state.ledger[2]).toEqual({
      id: dayOne.entries[0].id,
      day: 1,
      category: 'loan_interest',
      amount: -10,
      refId: big.id,
      note: 'Daily loan interest',
    });
    expect(state.ledger[3]).toEqual({
      id: dayOne.entries[1].id,
      day: 1,
      category: 'loan_interest',
      amount: -1,
      refId: small.id,
      note: 'Daily loan interest',
    });
    expect(big.interestPaid).toBe(10);
    expect(small.interestPaid).toBe(1);
    expect(big.lastInterestDay).toBe(1);
    expect(small.lastInterestDay).toBe(1);
    expect(big.balance).toBe(10_000);
    expect(small.balance).toBe(500);
    expect(state.money).toBe(OPENING + 10_489);
    expect(state.company.debt).toBe(10_500);

    // Calling again on the same day charges nothing.
    expect(accrueDailyInterest(state)).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(state.money).toBe(OPENING + 10_489);
    expect(state.ledger.length).toBe(4);
    expect(big.interestPaid).toBe(10);

    // Partial repayment lowers the balance, so the next day costs less interest.
    const repaid = repayLoan(state, { loanId: big.id, amount: 4_000 });
    expect(repaid.ok).toBe(true);
    expect(big.balance).toBe(6_000);
    expect(state.company.debt).toBe(6_500);

    tickDay(sim);
    expect(state.day).toBe(2);
    const dayTwo = accrueDailyInterest(state);
    expect(dayTwo.charges).toEqual([
      { loanId: big.id, days: 1, amount: 6 },
      { loanId: small.id, days: 1, amount: 1 },
    ]);
    expect(dayTwo.totalInterest).toBe(7);
    expect(big.interestPaid).toBe(16);
    expect(small.interestPaid).toBe(2);
    expect(state.money).toBe(OPENING + 6_482);
    expect(state.ledger.length).toBe(7);

    // Paid loans stop accruing; their last interest day and totals stay put.
    expect(repayLoan(state, { loanId: small.id, amount: 500 }).ok).toBe(true);
    expect(small.status).toBe('paid');
    expect(small.interestPaid).toBe(2);
    const smallLedgerCount = state.ledger.length;
    tickDay(sim);
    expect(state.day).toBe(3);
    const dayThree = accrueDailyInterest(state);
    expect(dayThree.charges).toEqual([{ loanId: big.id, days: 1, amount: 6 }]);
    expect(dayThree.totalInterest).toBe(6);
    expect(dayThree.entries.length).toBe(1);
    expect(big.interestPaid).toBe(22);
    expect(big.lastInterestDay).toBe(3);
    expect(small.interestPaid).toBe(2);
    expect(small.lastInterestDay).toBe(2);
    expect(state.ledger.length).toBe(smallLedgerCount + 1);
    expect(state.money).toBe(OPENING + 5_976);

    // Cash, ledger totals and loan totals all agree.
    expect(reconcileCash(state.ledger, OPENING, state.money).balanced).toBe(true);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 9,
      income: 10_500,
      expenses: 4_524,
      net: 5_976,
    });
    expect(state.money).toBe(OPENING + 5_976);
    expect(state.company.debt).toBe(6_000);
    expect(getLoanTotals(state)).toEqual({
      activeCount: 1,
      paidCount: 1,
      principalBorrowed: 10_500,
      principalOutstanding: 6_000,
      principalRepaid: 4_500,
      interestPaid: 24,
    });
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateLoans(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('accrueDailyInterest catches up missed days, handles zero rates and rejects corrupt state', () => {
    const sim = freshSim();
    const state = sim.state;
    const loan = borrowOk(state, 10_000);
    expect(state.money).toBe(OPENING + 10_000);

    // Three days pass without an accrual call: one charge of 3 x $10 at the current day.
    state.day = 3;
    const catchUp = accrueDailyInterest(state);
    expect(catchUp.charges).toEqual([{ loanId: loan.id, days: 3, amount: 30 }]);
    expect(catchUp.totalInterest).toBe(30);
    expect(catchUp.entries.length).toBe(1);
    expect(catchUp.entries[0]).toEqual({
      id: state.ledger[1].id,
      day: 3,
      category: 'loan_interest',
      amount: -30,
      refId: loan.id,
      note: 'Loan interest for 3 days',
    });
    expect(loan.interestPaid).toBe(30);
    expect(loan.lastInterestDay).toBe(3);
    expect(state.money).toBe(OPENING + 9_970);
    expect(accrueDailyInterest(state)).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(validateLoans(state)).toEqual([]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);

    // A zero rate stores rate 0 on the loan and charges nothing, but still marks the day.
    const free = freshSim();
    const freeLoan = borrowOk(free.state, 2_000, { rules: { dailyInterestRate: 0 } });
    expect(freeLoan.dailyRate).toBe(0);
    free.state.day = 5;
    const freeAccrual = accrueDailyInterest(free.state);
    expect(freeAccrual).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(freeLoan.interestPaid).toBe(0);
    expect(freeLoan.lastInterestDay).toBe(5);
    expect(free.state.ledger.length).toBe(1);
    expect(free.state.money).toBe(OPENING + 2_000);

    // A custom rate rounds to whole dollars per day: $750 at 1% pays $8 per day (7.5 rounds up).
    const high = freshSim();
    const highLoan = borrowOk(high.state, 750, {
      rules: { minLoan: 100, maxLoan: 1_000, maxDebt: 5_000, dailyInterestRate: 0.01 },
    });
    high.state.day = 1;
    const highAccrual = accrueDailyInterest(high.state);
    expect(highAccrual.charges).toEqual([{ loanId: highLoan.id, days: 1, amount: 8 }]);
    expect(highLoan.interestPaid).toBe(8);
    expect(high.state.money).toBe(OPENING + 750 - 8);

    // Corrupt loan data or days throws before touching cash or the ledger.
    const corruptLoans = plain(sim);
    corruptLoans.loans = 'not a list';
    expect(() => accrueDailyInterest(corruptLoans)).toThrow('Loans must be a list.');
    const negativeDay = plain(sim);
    negativeDay.day = -1;
    expect(() => accrueDailyInterest(negativeDay)).toThrow(
      'Game day must be a non-negative integer to record a ledger entry.',
    );
    const badLastDay = plain(sim);
    (badLastDay.loans as Loan[])[0].lastInterestDay = 99;
    expect(() => accrueDailyInterest(badLastDay)).toThrow(
      `Loan ${loan.id} has an invalid last interest day.`,
    );
    const noLedger = plain(sim);
    (noLedger as { ledger?: unknown }).ledger = null;
    expect(() => accrueDailyInterest(noLedger)).toThrow(
      'Game state needs a ledger list to accrue loan interest.',
    );
    const badCash = plain(sim);
    badCash.money = Number.NaN;
    expect(() => accrueDailyInterest(badCash)).toThrow(
      'Game cash must be a finite number to record a cash entry.',
    );
    // The original state still works after the failed attempts.
    const originalLoans = plain(sim).loans as Loan[];
    expect(originalLoans).toEqual([loan]);
  });

  test('loans round-trip through JSON save, v8 validation and Simulation.loadState', () => {
    const sim = freshSim();
    const state = sim.state;
    expect(validateLoans(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    const first = borrowOk(state, 10_000);
    tickDay(sim);
    const dayOne = accrueDailyInterest(state);
    expect(dayOne.totalInterest).toBe(10);
    expect(repayLoan(state, { loanId: first.id, amount: 2_000 }).ok).toBe(true);
    const secondResult = borrowLoan(state, { amount: 800, note: 'Second loan' });
    expect(secondResult.ok).toBe(true);
    const second = secondResult.loan!;
    tickDay(sim);
    const dayTwo = accrueDailyInterest(state);
    expect(dayTwo.totalInterest).toBe(9);
    expect(state.day).toBe(2);
    expect(state.money).toBe(58_781);
    expect(state.company.debt).toBe(8_800);
    expect(first).toMatchObject({
      balance: 8_000,
      principalRepaid: 2_000,
      interestPaid: 18,
      lastInterestDay: 2,
      status: 'active',
      closedDay: null,
    });
    expect(second).toMatchObject({
      balance: 800,
      principalRepaid: 0,
      interestPaid: 1,
      lastInterestDay: 2,
      status: 'active',
      closedDay: null,
    });
    expect(state.ledger.length).toBe(6);
    expect(ledgerTotals(state.ledger)).toEqual({
      count: 6,
      income: 10_800,
      expenses: 2_019,
      net: 8_781,
    });

    // Save to JSON text like localStorage does, validate, then load into a fresh simulation.
    const savedText = JSON.stringify(state);
    const raw = JSON.parse(savedText) as Record<string, unknown>;
    expect(Array.isArray(raw.loans)).toBe(true);
    expect((raw.loans as Loan[]).length).toBe(2);
    const validated = validateGameState(raw);
    expect(validated).not.toBeNull();
    expect(validateLoans(validated)).toEqual([]);
    expect(getLoans(validated!)).toEqual([first, second]);
    expect(validated!.company.debt).toBe(8_800);
    expect(validated!.ledger).toEqual(clone(state.ledger));

    const restored = freshSim();
    restored.loadState(validated!);
    expect(restored.state.day).toBe(2);
    expect(restored.state.money).toBe(58_781);
    expect(restored.state.company.debt).toBe(8_800);
    expect(getLoans(restored.state)).toEqual([first, second]);
    expect(getTotalDebt(restored.state)).toBe(8_800);
    expect(getActiveLoans(restored.state).length).toBe(2);
    expect(getLoanTotals(restored.state)).toEqual({
      activeCount: 2,
      paidCount: 0,
      principalBorrowed: 10_800,
      principalOutstanding: 8_800,
      principalRepaid: 2_000,
      interestPaid: 19,
    });
    expect(validateLoans(restored.state)).toEqual([]);
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(reconcileCash(restored.state.ledger, OPENING, restored.state.money).balanced).toBe(true);

    // Loans keep working after the load: next day accrues on the saved balances.
    tickDay(restored);
    expect(restored.state.day).toBe(3);
    const dayThree = accrueDailyInterest(restored.state);
    expect(dayThree.charges).toEqual([
      { loanId: first.id, days: 1, amount: 8 },
      { loanId: second.id, days: 1, amount: 1 },
    ]);
    expect(dayThree.totalInterest).toBe(9);
    expect(restored.state.money).toBe(58_772);
    expect(getLoan(restored.state, first.id)!.interestPaid).toBe(26);
    expect(getLoan(restored.state, second.id)!.interestPaid).toBe(2);
    expect(restored.state.ledger.length).toBe(8);
    expect(reconcileCash(restored.state.ledger, OPENING, restored.state.money).balanced).toBe(true);

    const repaidAfterLoad = repayLoan(restored.state, { loanId: first.id, amount: 8_000 });
    expect(repaidAfterLoad.ok).toBe(true);
    expect(getLoan(restored.state, first.id)).toMatchObject({
      balance: 0,
      principalRepaid: 10_000,
      status: 'paid',
      closedDay: 3,
    });
    expect(restored.state.company.debt).toBe(800);
    expect(validateLoans(restored.state)).toEqual([]);

    // The extended state saves again without losing loans or history.
    const again = validateGameState(JSON.parse(JSON.stringify(restored.state)));
    expect(again).not.toBeNull();
    expect(validateLoans(again)).toEqual([]);
    expect(getLoanTotals(again!).activeCount).toBe(1);
    expect(getLoanTotals(again!).paidCount).toBe(1);
    expect(getLoan(again!, first.id)).toMatchObject({ status: 'paid', closedDay: 3 });
    expect(again!.ledger.length).toBe(9);
  });

  test('validateLoans reports corrupt loan books and mismatched company debt', () => {
    const sim = freshSim();
    const state = sim.state;
    const active = borrowOk(state, 5_000);
    const paidLoan = borrowOk(state, 1_000);
    expect(repayLoan(state, { loanId: paidLoan.id, amount: 1_000 }).ok).toBe(true);
    const valid = plain(sim);
    expect(validateLoans(valid)).toEqual([]);
    expect(valid.company.debt).toBe(5_000);
    expect((valid.loans as Loan[]).length).toBe(2);

    const errorsOf = (edit: (raw: Record<string, any>) => void): string[] => {
      const raw = clone(valid) as Record<string, any>;
      edit(raw);
      return validateLoans(raw);
    };

    expect(validateLoans(null)).toEqual(['Game state must be an object.']);
    expect(validateLoans([])).toEqual(['Game state must be an object.']);
    expect(validateLoans({})).toEqual([]);
    expect(validateLoans({ company: { debt: 50 } })).toEqual([
      'Company debt 50 does not match outstanding loan balance 0.',
    ]);
    expect(errorsOf((raw) => (raw.loans = 'nope'))).toEqual(['Loans must be a list.']);
    expect(errorsOf((raw) => (raw.loans[0] = null))).toContain('Loan 0 must be an object.');

    // Company debt must mirror the active balances.
    expect(errorsOf((raw) => (raw.company.debt = 123))).toContain(
      'Company debt 123 does not match outstanding loan balance 5000.',
    );
    expect(errorsOf((raw) => (raw.company.debt = 'lots'))).toContain(
      'Company debt must be a non-negative finite number.',
    );
    expect(errorsOf((raw) => (raw.company.debt = -1))).toContain(
      'Company debt must be a non-negative finite number.',
    );
    expect(errorsOf((raw) => (raw.loans = []))).toEqual([
      'Company debt 5000 does not match outstanding loan balance 0.',
    ]);
    expect(
      errorsOf((raw) => {
        raw.company.debt = 0;
        delete raw.loans;
      }),
    ).toEqual([]);

    // IDs.
    expect(errorsOf((raw) => (raw.loans[0].id = 0))).toContain(
      'Loan 0 needs a positive integer id.',
    );
    expect(errorsOf((raw) => (raw.loans[1].id = raw.loans[0].id))).toEqual([
      `Loan 1 repeats id ${active.id}.`,
    ]);
    const nextId = valid.nextId;
    expect(errorsOf((raw) => (raw.loans[0].id = nextId))).toContain(
      `Loan 0 id must be lower than nextId ${nextId}.`,
    );

    // Principal and balance.
    expect(errorsOf((raw) => (raw.loans[0].principal = 0))).toContain(
      'Loan 0 needs a positive whole-dollar principal.',
    );
    expect(errorsOf((raw) => (raw.loans[0].principal = 5_000.5))).toContain(
      'Loan 0 needs a positive whole-dollar principal.',
    );
    expect(errorsOf((raw) => (raw.loans[0].balance = 5_001))).toContain(
      'Loan 0 balance cannot be higher than the principal.',
    );
    expect(errorsOf((raw) => (raw.loans[0].balance = 10.5))).toContain(
      'Loan 0 balance must be a whole number of dollars.',
    );
    expect(errorsOf((raw) => (raw.loans[0].balance = -10))).toContain(
      'Loan 0 balance must be a whole number of dollars.',
    );

    // Rate, days and totals.
    expect(errorsOf((raw) => (raw.loans[0].dailyRate = -0.1))).toContain(
      'Loan 0 dailyRate must be a non-negative finite number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].dailyRate = 'x'))).toContain(
      'Loan 0 dailyRate must be a non-negative finite number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].takenDay = -1))).toContain(
      'Loan 0 takenDay must be a non-negative whole number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].takenDay = 1))).toContain(
      'Loan 0 takenDay cannot be later than the game day.',
    );
    expect(errorsOf((raw) => (raw.loans[0].lastInterestDay = -1))).toContain(
      'Loan 0 lastInterestDay must be a non-negative whole number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].lastInterestDay = 99))).toContain(
      'Loan 0 lastInterestDay cannot be later than the game day.',
    );
    expect(
      errorsOf((raw) => {
        raw.loans[0].takenDay = 1;
        raw.loans[0].lastInterestDay = 0;
      }),
    ).toContain('Loan 0 lastInterestDay cannot be before takenDay.');
    expect(errorsOf((raw) => (raw.loans[0].interestPaid = -5))).toContain(
      'Loan 0 interestPaid must be a non-negative whole number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].principalRepaid = 1.5))).toContain(
      'Loan 0 principalRepaid must be a non-negative whole number.',
    );
    expect(errorsOf((raw) => (raw.loans[0].principalRepaid = 1_000))).toContain(
      'Loan 0 principalRepaid plus balance must equal the principal.',
    );
    expect(errorsOf((raw) => (raw.loans[0].closedDay = 'today'))).toContain(
      'Loan 0 closedDay must be a non-negative whole number or null.',
    );

    // Status rules for active and paid loans.
    expect(errorsOf((raw) => (raw.loans[0].status = 'open'))).toContain(
      'Loan 0 status must be active or paid.',
    );
    expect(errorsOf((raw) => (raw.loans[0].closedDay = 0))).toContain(
      'Loan 0 active loan cannot have a closedDay.',
    );
    const activeZero = errorsOf((raw) => {
      raw.loans[0].balance = 0;
      raw.loans[0].principalRepaid = 5_000;
      raw.company.debt = 0;
    });
    expect(activeZero).toEqual(['Loan 0 active loan needs a balance above zero.']);
    const paidWithBalance = errorsOf((raw) => {
      raw.loans[1].balance = 10;
      raw.loans[1].principalRepaid = 990;
    });
    expect(paidWithBalance).toEqual(['Loan 1 paid loan needs a zero balance.']);
    const paidNoClose = errorsOf((raw) => {
      raw.loans[1].closedDay = null;
    });
    expect(paidNoClose).toEqual(['Loan 1 paid loan needs a closedDay.']);
    expect(errorsOf((raw) => (raw.loans[1].closedDay = 5))).toContain(
      'Loan 1 closedDay cannot be later than the game day.',
    );
    const paidAsActive = errorsOf((raw) => {
      raw.loans[1].status = 'active';
    });
    expect(paidAsActive).toEqual([
      'Loan 1 active loan needs a balance above zero.',
      'Loan 1 active loan cannot have a closedDay.',
    ]);

    // The untouched saved state stays valid.
    expect(validateLoans(valid)).toEqual([]);
  });

  test('loan ids share GameState.nextId and never clash with ledger ids', () => {
    const sim = freshSim();
    const state = sim.state;
    const startNextId = state.nextId;
    const a = borrowOk(state, 1_000);
    const b = borrowOk(state, 2_000);
    const c = borrowOk(state, 3_000);
    expect(a.id).toBe(startNextId);
    expect(b.id).toBe(startNextId + 2);
    expect(c.id).toBe(startNextId + 4);
    expect(state.ledger.map((entry) => entry.id)).toEqual([
      startNextId + 1,
      startNextId + 3,
      startNextId + 5,
    ]);
    expect(state.ledger.map((entry) => entry.refId)).toEqual([a.id, b.id, c.id]);

    const ids = [a.id, b.id, c.id, ...state.ledger.map((entry) => entry.id)];
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.max(...ids)).toBe(state.nextId - 1);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateLoans(state)).toEqual([]);

    expect(repayLoan(state, { loanId: b.id, amount: 1_000 }).ok).toBe(true);
    expect(getLoan(state, b.id)).toMatchObject({ balance: 1_000, status: 'active' });
    expect(getLoan(state, a.id)).toBe(getLoans(state)[0]);
    expect(validateLoans(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('borrow and repay limits follow the difficulty stored on the game state', () => {
    // Normal is the default and matches the shared rules.
    const normal = freshSim();
    expect(getLoanRulesForState(normal.state)).toEqual(LOAN_RULES);
    expect(borrowLoan(normal.state, { amount: 10_000 }).ok).toBe(true);
    expect(borrowLoan(normal.state, { amount: 10_000 }).ok).toBe(true);
    expect(borrowLoan(normal.state, { amount: 500 })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $20000.',
    });

    // Hard: $5,000 per loan, $8,000 total debt and 2 active loans.
    const hard = freshSim();
    expect(applyDifficulty(hard.state, 'hard').ok).toBe(true);
    expect(getLoanRulesForState(hard.state)).toEqual({
      minLoan: 500,
      maxLoan: 5_000,
      maxDebt: 8_000,
      maxActiveLoans: 2,
      dailyInterestRate: LOAN_RULES.dailyInterestRate,
    });
    expect(checkBorrowLoan(hard.state, { amount: 5_001 })).toEqual({
      ok: false,
      error: 'Loan amount can be at most $5000.',
    });
    expect(borrowLoan(hard.state, { amount: 5_000 }).ok).toBe(true);
    expect(borrowLoan(hard.state, { amount: 4_000 })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $8000.',
    });
    expect(borrowLoan(hard.state, { amount: 3_000 }).ok).toBe(true);
    expect(hard.state.company.debt).toBe(8_000);
    expect(borrowLoan(hard.state, { amount: 500 })).toEqual({
      ok: false,
      error: 'You can have at most 2 active loans.',
    });
    expect(hard.state.money).toBe(25_000 + 8_000);
    expect(validateLoans(hard.state)).toEqual([]);

    // Easy: $20,000 per loan, $50,000 total debt and 5 active loans.
    const easy = freshSim();
    expect(applyDifficulty(easy.state, 'easy').ok).toBe(true);
    expect(getLoanRulesForState(easy.state)).toEqual({
      minLoan: 500,
      maxLoan: 20_000,
      maxDebt: 50_000,
      maxActiveLoans: 5,
      dailyInterestRate: LOAN_RULES.dailyInterestRate,
    });
    expect(borrowLoan(easy.state, { amount: 20_000 }).ok).toBe(true);
    expect(borrowLoan(easy.state, { amount: 20_000 }).ok).toBe(true);
    expect(borrowLoan(easy.state, { amount: 10_000 }).ok).toBe(true);
    expect(easy.state.company.debt).toBe(50_000);
    expect(borrowLoan(easy.state, { amount: 500 })).toEqual({
      ok: false,
      error: 'Total debt cannot pass $50000.',
    });

    // Explicit rules still override the difficulty limits.
    const custom = freshSim();
    expect(applyDifficulty(custom.state, 'hard').ok).toBe(true);
    expect(
      borrowLoan(custom.state, { amount: 6_000 }, { rules: { maxLoan: 10_000 } }).ok,
    ).toBe(true);

    // An unknown difficulty is rejected without changing the state.
    const broken = freshSim();
    const brokenRaw = plain(broken) as PlainState & { difficulty?: unknown };
    brokenRaw.difficulty = 'nightmare';
    const before = JSON.stringify(brokenRaw);
    expect(borrowLoan(brokenRaw, { amount: 1_000 })).toEqual({
      ok: false,
      error: 'Unknown difficulty: nightmare.',
    });
    expect(checkBorrowLoan(brokenRaw, { amount: 1_000 })).toEqual({
      ok: false,
      error: 'Unknown difficulty: nightmare.',
    });
    expect(JSON.stringify(brokenRaw)).toBe(before);
  });

  test('live loan interest posts once per loan per day from the tick and never twice', () => {
    const sim = freshSim();
    const state = sim.state;
    const big = borrowOk(state, 10_000);
    expect(areLiveLoansActive(state)).toBe(false);

    // Library-only states do not accrue on tick: existing callers keep manual accrual.
    tickDay(sim);
    expect(state.day).toBe(1);
    expect(state.ledger.filter((entry) => entry.category === 'loan_interest')).toEqual([]);
    expect(big.lastInterestDay).toBe(0);

    // Opening the live loan path turns on daily tick accrual and settles the missed day.
    activateLiveLoans(state);
    expect(areLiveLoansActive(state)).toBe(true);
    const settle = accrueLiveLoanInterest(state);
    expect(settle.charges).toEqual([{ loanId: big.id, days: 1, amount: 10 }]);
    expect(state.ledger.filter((entry) => entry.category === 'loan_interest').length).toBe(1);

    // The next day rollover posts one interest row for each active loan.
    const small = borrowOk(state, 500);
    tickDay(sim);
    expect(state.day).toBe(2);
    const dayTwoEntries = state.ledger.filter(
      (entry) => entry.category === 'loan_interest' && entry.day === 2,
    );
    expect(dayTwoEntries.map((entry) => entry.refId)).toEqual([big.id, small.id]);
    expect(dayTwoEntries.map((entry) => entry.amount)).toEqual([-10, -1]);
    expect(big.lastInterestDay).toBe(2);
    expect(small.lastInterestDay).toBe(2);

    // Repeated calls on the same day never post a second row.
    const ledgerCount = state.ledger.length;
    expect(accrueLiveLoanInterest(state)).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(accrueDailyInterest(state)).toEqual({ charges: [], totalInterest: 0, entries: [] });
    expect(state.ledger.length).toBe(ledgerCount);
    expect(big.interestPaid).toBe(20);
    expect(small.interestPaid).toBe(1);
    expect(state.money).toBe(OPENING + 10_500 - 21);
    expect(state.company.debt).toBe(10_500);
    expect(reconcileCash(state.ledger, OPENING, state.money).balanced).toBe(true);
    expect(validateLoans(state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });
});
