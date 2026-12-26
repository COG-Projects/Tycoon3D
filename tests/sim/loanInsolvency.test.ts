import { describe, expect, test } from 'bun:test';
import { validateGameState } from '../../src/save';
import { SETTINGS } from '../../src/data/settings';
import {
  accrueDailyInterest,
  activateLiveLoans,
  borrowLoan,
  getDailyInterest,
  getLoanTotals,
  getTotalDebt,
  repayLoan,
  validateLoans,
  type Loan,
} from '../../src/sim/economy/loans';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

// ECO-026: live daily loan interest stops at the cash on hand and capitalizes the unpaid
// part into the loan balance. Only whole dollars are paid, so fractional cash never breaks
// the loan invariants and capitalized books stay valid for save validation.

type PlainState = GameState & { loans?: unknown };

function plain(sim: Simulation): PlainState {
  return JSON.parse(JSON.stringify(sim.state)) as PlainState;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function tickDays(sim: Simulation, days = 1): void {
  const startDay = sim.state.day;
  for (let i = 0; i < SETTINGS.ticksPerDay * days; i++) sim.tick();
  expect(sim.state.day).toBe(startDay + days);
}

function borrowOk(state: GameState, amount: number): Loan {
  const result = borrowLoan(state, { amount });
  expect(result.ok).toBe(true);
  expect(result.error).toBeUndefined();
  return result.loan!;
}

// A free flat land tile for a road, so road upkeep runs in the live day rollover.
function freeLandSpot(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!sim.inBounds(x, y)) continue;
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0 || sim.state.roads[i]) continue;
      if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) continue;
      if (sim.townBuildingAt(x, y)) continue;
      return { x, y };
    }
  }
  throw new Error('No free land tile found.');
}

function sumEntries(entries: { amount: number }[]): number {
  let sum = 0;
  for (const entry of entries) sum += entry.amount;
  return sum;
}

describe('ECO-026 live loan interest stops at zero cash', () => {
  test('a live loan with zero cash and no vehicles keeps cash at zero and capitalizes unpaid interest', () => {
    const sim = Simulation.newGame(71);
    expect(sim.state.vehicles).toHaveLength(0);
    activateLiveLoans(sim.state);
    const loan = borrowOk(sim.state, 5_000);
    expect(getDailyInterest(loan.balance, loan.dailyRate)).toBe(5);
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBe(0);
    // The paid part is 0, so no loan_interest ledger entry is booked.
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
    expect(sim.state.ledger.some((entry) => entry.category === 'loan_interest')).toBe(false);
    // No interest is lost: the full due amount joins the balance.
    expect(loan.balance).toBe(5_005);
    expect(loan.principal).toBe(5_000);
    expect(loan.interestPaid).toBe(0);
    expect(loan.lastInterestDay).toBe(1);
    expect(loan.status).toBe('active');
    expect(getTotalDebt(sim.state)).toBe(5_005);
    expect(getLoanTotals(sim.state).principalOutstanding).toBe(5_005);
    expect(getLoanTotals(sim.state).interestPaid).toBe(0);
    expect(sim.state.company.debt).toBe(5_005);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
    expect(sim.state.vehicles).toHaveLength(0);

    // A second cashless day capitalizes interest on the higher balance and stays at zero.
    expect(getDailyInterest(loan.balance, loan.dailyRate)).toBe(5);
    tickDays(sim);
    expect(sim.state.day).toBe(2);
    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
    expect(loan.balance).toBe(5_010);
    expect(loan.interestPaid).toBe(0);
    expect(loan.lastInterestDay).toBe(2);
    expect(sim.state.company.debt).toBe(5_010);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('a partly funded interest day pays whole dollars and capitalizes the remainder', () => {
    const sim = Simulation.newGame(72);
    activateLiveLoans(sim.state);
    const loan = borrowOk(sim.state, 10_000);
    expect(getDailyInterest(loan.balance, loan.dailyRate)).toBe(10);
    // Cash with cents (as daily upkeep and running costs leave it): $3.47 covers $3.
    sim.state.money = 3.47;
    const opening = sim.state.money;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBeCloseTo(0.47, 6);
    const newEntries = sim.state.ledger.slice(ledgerBefore);
    expect(newEntries).toHaveLength(1);
    expect(newEntries[0]).toMatchObject({
      day: 1,
      category: 'loan_interest',
      amount: -3,
      refId: loan.id,
      note: 'Daily loan interest',
    });
    expect(sumEntries(newEntries)).toBeCloseTo(sim.state.money - opening, 6);
    expect(loan.balance).toBe(10_007);
    expect(loan.interestPaid).toBe(3);
    expect(loan.lastInterestDay).toBe(1);
    expect(sim.state.company.debt).toBe(10_007);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Under one dollar of cash no whole dollar can be paid: no entry, the whole charge
    // capitalizes and the cents stay in cash.
    sim.state.money = 0.6;
    const dueDayTwo = getDailyInterest(loan.balance, loan.dailyRate);
    expect(dueDayTwo).toBe(10);
    const ledgerBeforeDayTwo = sim.state.ledger.length;
    tickDays(sim);
    expect(sim.state.day).toBe(2);
    expect(sim.state.money).toBeCloseTo(0.6, 6);
    expect(sim.state.ledger).toHaveLength(ledgerBeforeDayTwo);
    expect(loan.balance).toBe(10_007 + dueDayTwo);
    expect(loan.interestPaid).toBe(3);
    expect(loan.lastInterestDay).toBe(2);
    expect(sim.state.company.debt).toBe(10_017);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Missed days catch up in one charge: 3 days due, $7.25 cash pays $7 and capitalizes the rest.
    sim.state.money = 7.25;
    sim.state.day = 5;
    const ledgerBeforeCatchUp = sim.state.ledger.length;
    const catchUpDue = getDailyInterest(loan.balance, loan.dailyRate) * 3;
    expect(catchUpDue).toBe(30);
    const catchUp = accrueDailyInterest(sim.state);
    expect(catchUp.charges).toEqual([{ loanId: loan.id, days: 3, amount: 7 }]);
    expect(catchUp.totalInterest).toBe(7);
    expect(catchUp.entries).toHaveLength(1);
    expect(catchUp.entries[0]).toMatchObject({
      day: 5,
      category: 'loan_interest',
      amount: -7,
      refId: loan.id,
      note: 'Loan interest for 3 days',
    });
    expect(sim.state.ledger).toHaveLength(ledgerBeforeCatchUp + 1);
    expect(sim.state.money).toBeCloseTo(0.25, 6);
    expect(loan.balance).toBe(10_017 + (catchUpDue - 7));
    expect(loan.interestPaid).toBe(10);
    expect(loan.lastInterestDay).toBe(5);
    expect(sim.state.company.debt).toBe(10_040);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('a funded live interest day charges as before with one balanced ledger entry', () => {
    const sim = Simulation.newGame(73);
    activateLiveLoans(sim.state);
    const loan = borrowOk(sim.state, 5_000);
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    expect(due).toBe(5);
    sim.state.money = 100.99;
    const opening = sim.state.money;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBeCloseTo(95.99, 6);
    const newEntries = sim.state.ledger.slice(ledgerBefore);
    expect(newEntries).toHaveLength(1);
    expect(newEntries[0]).toMatchObject({
      day: 1,
      category: 'loan_interest',
      amount: -5,
      refId: loan.id,
      note: 'Daily loan interest',
    });
    expect(loan.balance).toBe(5_000);
    expect(loan.interestPaid).toBe(5);
    expect(loan.lastInterestDay).toBe(1);
    expect(sim.state.company.debt).toBe(5_000);
    expect(sumEntries(newEntries)).toBeCloseTo(sim.state.money - opening, 6);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('limited cash pays loans in order and capitalizes each unpaid remainder', () => {
    const sim = Simulation.newGame(77);
    activateLiveLoans(sim.state);
    const first = borrowOk(sim.state, 5_000);
    const second = borrowOk(sim.state, 1_000);
    expect(getDailyInterest(first.balance, first.dailyRate)).toBe(5);
    expect(getDailyInterest(second.balance, second.dailyRate)).toBe(1);
    // $5.40 covers the first loan's $5; the second loan's $1 is fully capitalized.
    sim.state.money = 5.4;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBeCloseTo(0.4, 6);
    const newEntries = sim.state.ledger.slice(ledgerBefore);
    expect(newEntries.map((entry) => [entry.category, entry.amount, entry.refId])).toEqual([
      ['loan_interest', -5, first.id],
    ]);
    expect(first.balance).toBe(5_000);
    expect(first.interestPaid).toBe(5);
    expect(second.balance).toBe(1_001);
    expect(second.interestPaid).toBe(0);
    expect(sim.state.company.debt).toBe(6_001);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('road upkeep charges before live loan interest and capped interest stays whole dollars', () => {
    const sim = Simulation.newGame(76);
    const spot = freeLandSpot(sim);
    expect(sim.buildRoad(spot.x, spot.y).ok).toBe(true);
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    expect(upkeep).toBeGreaterThan(0);
    activateLiveLoans(sim.state);
    const loan = borrowOk(sim.state, 5_000);
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    expect(due).toBe(5);
    // Cash after upkeep leaves $2.75: $2 whole dollars go to interest and $0.75 stays in cash.
    sim.state.money = upkeep + 2.75;
    const opening = sim.state.money;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBeCloseTo(0.75, 6);
    const newEntries = sim.state.ledger.slice(ledgerBefore);
    const upkeepEntries = newEntries.filter((entry) => entry.category === 'maintenance');
    expect(upkeepEntries).toHaveLength(1);
    expect(upkeepEntries[0]!.amount).toBeCloseTo(-upkeep, 3);
    const interestEntries = newEntries.filter((entry) => entry.category === 'loan_interest');
    expect(interestEntries).toHaveLength(1);
    expect(interestEntries[0]).toMatchObject({ category: 'loan_interest', amount: -2, refId: loan.id });
    expect(sumEntries(newEntries)).toBeCloseTo(sim.state.money - opening, 6);
    expect(loan.balance).toBe(5_003);
    expect(loan.interestPaid).toBe(2);
    expect(loan.lastInterestDay).toBe(1);
    expect(sim.state.company.debt).toBe(5_003);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();
  });

  test('capitalized books stay valid through repayments and corrupt books are still rejected', () => {
    const sim = Simulation.newGame(74);
    activateLiveLoans(sim.state);
    const loan = borrowOk(sim.state, 5_000);
    sim.state.money = 2.5;
    tickDays(sim);
    expect(sim.state.day).toBe(1);
    expect(loan.balance).toBe(5_003);
    expect(loan.interestPaid).toBe(2);
    expect(sim.state.money).toBeCloseTo(0.5, 6);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Repaying part of a capitalized balance keeps the book valid.
    sim.state.money = 1_003;
    const partial = repayLoan(sim.state, { loanId: loan.id, amount: 1_003 });
    expect(partial.ok).toBe(true);
    expect(loan.balance).toBe(4_000);
    expect(loan.principalRepaid).toBe(1_003);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Paying off the rest (including capitalized interest) closes the loan and stays valid.
    sim.state.money = 4_000;
    const full = repayLoan(sim.state, { loanId: loan.id, amount: 4_000 });
    expect(full.ok).toBe(true);
    expect(loan.status).toBe('paid');
    expect(loan.balance).toBe(0);
    expect(loan.principalRepaid).toBe(5_003);
    expect(loan.closedDay).toBe(1);
    expect(sim.state.company.debt).toBe(0);
    expect(validateLoans(sim.state)).toEqual([]);
    expect(validateGameState(plain(sim))).not.toBeNull();

    // Corrupt books are still rejected, even after interest days.
    const valid = plain(sim);
    const errorsOf = (edit: (raw: Record<string, any>) => void): string[] => {
      const raw = clone(valid) as Record<string, any>;
      edit(raw);
      return validateLoans(raw);
    };
    expect(errorsOf((raw) => (raw.loans[0].balance = 10.5))).toContain(
      'Loan 0 balance must be a whole number of dollars.',
    );
    expect(errorsOf((raw) => (raw.loans[0].balance = -10))).toContain(
      'Loan 0 balance must be a whole number of dollars.',
    );
    expect(errorsOf((raw) => (raw.loans[0].principalRepaid = 1_000))).toContain(
      'Loan 0 principalRepaid plus balance cannot be lower than the principal.',
    );
    expect(errorsOf((raw) => (raw.company.debt = 1))).toContain(
      'Company debt 1 does not match outstanding loan balance 0.',
    );
    const wrongDebt = clone(valid) as Record<string, any>;
    wrongDebt.company.debt = 1;
    expect(validateGameState(wrongDebt)).toBeNull();

    // Before any interest day an excess balance is still corruption.
    const fresh = Simulation.newGame(75);
    const freshLoan = borrowOk(fresh.state, 5_000);
    expect(freshLoan.lastInterestDay).toBe(freshLoan.takenDay);
    const noAccrual = clone(plain(fresh)) as Record<string, any>;
    noAccrual.loans[0].balance = 5_001;
    noAccrual.company.debt = 5_001;
    expect(validateLoans(noAccrual)).toContain('Loan 0 balance cannot be higher than the principal.');
    expect(validateGameState(noAccrual)).toBeNull();
  });
});
