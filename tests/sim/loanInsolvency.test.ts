import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { getTruckType } from '../../src/data/truckTypes';
import { recordOtherIncome, reconcileCash } from '../../src/sim/economy/ledger';
import {
  activateLiveLoans,
  borrowLoan,
  getDailyInterest,
  getTotalDebt,
} from '../../src/sim/economy/loans';
import { calculateRoadUpkeepCost, getRoadSurfaceCounts } from '../../src/sim/roads/maintenance';
import { Simulation } from '../../src/sim/simulation';

// ECO-026: live daily loan interest stops at the cash on hand and capitalizes the unpaid
// part into the loan balance. Daily running costs and road upkeep still run first on the
// live day rollover, and a funded interest day charges exactly as before.

function tickDays(sim: Simulation, days: number): void {
  for (let k = 0; k < SETTINGS.ticksPerDay * days; k++) sim.tick();
}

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

describe('ECO-026 live loan interest stops at zero cash', () => {
  test('a live loan with zero cash and no vehicles keeps cash at zero and capitalizes unpaid interest', () => {
    const sim = Simulation.newGame(71);
    expect(sim.state.vehicles).toHaveLength(0);
    activateLiveLoans(sim.state);
    const borrowed = borrowLoan(sim.state, { amount: 5_000 });
    expect(borrowed.ok).toBe(true);
    const loan = borrowed.loan!;
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    expect(due).toBe(5);
    sim.state.money = 0;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBe(0);
    // The paid part is 0, so there is no loan_interest ledger entry.
    expect(sim.state.ledger).toHaveLength(ledgerBefore);
    expect(sim.state.ledger.some((entry) => entry.category === 'loan_interest')).toBe(false);
    // No interest is lost: the full due amount joins the balance.
    expect(loan.balance).toBe(5_000 + due);
    expect(loan.interestPaid).toBe(0);
    expect(loan.lastInterestDay).toBe(1);
    expect(getTotalDebt(sim.state)).toBe(5_000 + due);
    expect(sim.state.company.debt).toBe(5_000 + due);
    expect(sim.state.vehicles).toHaveLength(0);

    // A second cashless day capitalizes interest on the higher balance and stays at zero.
    const dayTwoDue = getDailyInterest(loan.balance, loan.dailyRate);
    tickDays(sim, 1);
    expect(sim.state.money).toBe(0);
    expect(loan.balance).toBe(5_000 + due + dayTwoDue);
    expect(loan.interestPaid).toBe(0);
    expect(loan.lastInterestDay).toBe(2);
    expect(sim.state.ledger.some((entry) => entry.category === 'loan_interest')).toBe(false);
  });

  test('a partly funded interest day charges the cash on hand, capitalizes the rest and recovers', () => {
    const sim = Simulation.newGame(72);
    activateLiveLoans(sim.state);
    const loan = borrowLoan(sim.state, { amount: 5_000 }).loan!;
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    expect(due).toBe(5);
    sim.state.money = 2;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBe(0);
    expect(sim.state.ledger).toHaveLength(ledgerBefore + 1);
    const entry = sim.state.ledger.at(-1)!;
    expect(entry).toMatchObject({
      day: 1,
      category: 'loan_interest',
      amount: -2,
      refId: loan.id,
      note: 'Daily loan interest',
    });
    expect(loan.balance).toBe(5_000 + due - 2);
    expect(loan.interestPaid).toBe(2);
    expect(loan.lastInterestDay).toBe(1);
    expect(getTotalDebt(sim.state)).toBe(5_000 + due - 2);
    expect(sim.state.company.debt).toBe(5_000 + due - 2);

    // New income covers the next day's interest on the capitalized balance.
    recordOtherIncome(sim.state, { amount: 10 });
    const nextDue = getDailyInterest(loan.balance, loan.dailyRate);
    tickDays(sim, 1);
    expect(sim.state.money).toBe(10 - nextDue);
    expect(loan.balance).toBe(5_000 + due - 2);
    expect(loan.interestPaid).toBe(2 + nextDue);
    expect(loan.lastInterestDay).toBe(2);
  });

  test('a funded live interest day charges as before with one balanced ledger entry', () => {
    const sim = Simulation.newGame(73);
    activateLiveLoans(sim.state);
    const loan = borrowLoan(sim.state, { amount: 5_000 }).loan!;
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    expect(due).toBe(5);
    const opening = SETTINGS.startingMoney;
    expect(sim.state.money).toBe(opening + 5_000);
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBe(opening + 5_000 - due);
    expect(sim.state.ledger).toHaveLength(ledgerBefore + 1);
    const entry = sim.state.ledger.at(-1)!;
    expect(entry).toMatchObject({
      day: 1,
      category: 'loan_interest',
      amount: -due,
      refId: loan.id,
      note: 'Daily loan interest',
    });
    expect(loan.balance).toBe(5_000);
    expect(loan.interestPaid).toBe(due);
    expect(loan.lastInterestDay).toBe(1);
    expect(sim.state.company.debt).toBe(5_000);
    expect(reconcileCash(sim.state.ledger, opening, sim.state.money).balanced).toBe(true);
  });

  test('running costs and road upkeep still charge before capped live loan interest', () => {
    const sim = Simulation.newGame(74);
    const spot = freeLandSpot(sim);
    expect(sim.buildRoad(spot.x, spot.y)).toEqual({ ok: true });
    expect(sim.buyTruck(spot.x, spot.y)).toEqual({ ok: true });
    const truck = sim.state.truck;
    if (!truck) throw new Error('Truck missing');
    activateLiveLoans(sim.state);
    const loan = borrowLoan(sim.state, { amount: 5_000 }).loan!;
    const due = getDailyInterest(loan.balance, loan.dailyRate);
    const runningCost = getTruckType(truck.typeId).runningCostPerDay;
    const upkeep = calculateRoadUpkeepCost(getRoadSurfaceCounts(sim.state), 1);
    // Cash covers running cost, road upkeep and $2 of the $5 interest.
    sim.state.money = runningCost + upkeep + 2;
    const ledgerBefore = sim.state.ledger.length;

    tickDays(sim, 1);
    expect(sim.state.day).toBe(1);
    expect(sim.state.money).toBeCloseTo(0, 6);
    expect(truck.runningCostTotal).toBeCloseTo(runningCost, 6);
    const newEntries = sim.state.ledger.slice(ledgerBefore);
    expect(newEntries.some((entry) => entry.category === 'maintenance' && entry.amount < 0)).toBe(true);
    const interestEntries = newEntries.filter((entry) => entry.category === 'loan_interest');
    expect(interestEntries).toHaveLength(1);
    expect(interestEntries[0]!.amount).toBeCloseTo(-2, 6);
    expect(loan.balance).toBeCloseTo(5_000 + due - 2, 6);
    expect(loan.interestPaid).toBeCloseTo(2, 6);
    expect(loan.lastInterestDay).toBe(1);
    expect(sim.state.ledger.some((entry) => entry.category === 'vehicle_sale')).toBe(false);
    expect(sim.state.vehicles.length).toBeGreaterThan(0);
  });
});
