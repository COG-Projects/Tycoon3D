import { describe, expect, test } from 'bun:test';
import { runBalance } from '../../scripts/balance';
import { CARGO_CATALOG } from '../../src/data/cargo/catalog';
import { COSTS } from '../../src/data/costs';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_LEVELS,
  DIFFICULTY_PROFILES,
  type DifficultyLevel,
} from '../../src/data/economy/difficulty';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { ALL_TRUCK_TYPES } from '../../src/data/vehicles/stage3';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import { RAIL_VEHICLE_TYPES } from '../../src/data/vehicles/railRoster';
import {
  acceptContract,
  applyContractEvents,
  createContractState,
  expireContracts,
  parseContractState,
  recordContractProgress,
  saveContractState,
} from '../../src/sim/economy/contracts';
import {
  cycleCargoPayment,
  cycleDemand,
  cyclePrice,
  cycleProfitability,
  economicCycle,
  economicCycleMultipliers,
  economicCycleSeries,
  type EconomicCyclePhase,
} from '../../src/sim/economy/cycles';
import {
  applyDifficulty,
  getDifficulty,
  getDifficultyLoanRules,
  getDifficultyStart,
  getEventPressure,
  getRivalStartingCash,
  getRivalStrength,
  validateDifficulty,
} from '../../src/sim/economy/difficulty';
import {
  companyValue,
  companyValueBreakdown,
  companyValueFromState,
} from '../../src/sim/economy/companyValue';
import {
  ledgerTotals,
  reconcileCash,
  recordContractReward,
  recordDeliveryIncome,
  recordLoanBorrowed,
  recordRunningCost,
  validateLedger,
} from '../../src/sim/economy/ledger';
import {
  LOAN_RULES,
  accrueDailyInterest,
  borrowLoan,
  getActiveLoans,
  getLoanTotals,
  getTotalDebt,
  repayLoan,
  validateLoans,
} from '../../src/sim/economy/loans';
import { createUnlockState } from '../../src/sim/unlocks/registry';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

const SEED = 31337;

function plainGame(): GameState {
  const sim = Simulation.newGame(SEED);
  const state = JSON.parse(JSON.stringify(sim.state)) as GameState;
  state.money = SETTINGS.startingMoney;
  state.ledger = [];
  state.nextId = 1;
  state.day = 0;
  state.unlocks = createUnlockState();
  return state;
}

describe('ECO-010 economy tests and balance', () => {
  test('ledger records income and expenses, reconciles cash and validates entries', () => {
    const state = plainGame();
    const opening = state.money;
    recordDeliveryIncome(state, { amount: 1_200, refId: 1, note: 'Grain delivery' });
    recordRunningCost(state, { amount: 150, refId: 1, note: 'Trip running cost' });
    recordContractReward(state, { amount: 2_500, note: 'Contract reward: starter_contract' });
    recordLoanBorrowed(state, { amount: 4_000, refId: 2, note: 'Loan received' });

    expect(state.money).toBe(opening + 1_200 - 150 + 2_500 + 4_000);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    const totals = ledgerTotals(state.ledger);
    expect(totals.count).toBe(4);
    expect(totals.income).toBe(1_200 + 2_500 + 4_000);
    expect(totals.expenses).toBe(150);
    expect(totals.net).toBe(totals.income - totals.expenses);
    const cash = reconcileCash(state.ledger, opening, state.money);
    expect(cash.balanced).toBe(true);
    expect(cash.difference).toBe(0);
    expect(state.ledger.map((entry) => entry.category)).toEqual([
      'delivery',
      'running_cost',
      'contract_reward',
      'loan_received',
    ]);
  });

  test('loans borrow, accrue daily interest, repay and close cleanly', () => {
    const state = plainGame();
    const opening = state.money;
    const borrowed = borrowLoan(state, { amount: 5_000, note: 'First loan' });
    expect(borrowed.ok).toBe(true);
    expect(borrowed.loan).toBeDefined();
    expect(state.money).toBe(opening + 5_000);
    expect(getTotalDebt(state)).toBe(5_000);
    expect(getActiveLoans(state)).toHaveLength(1);
    expect(validateLoans(state)).toEqual([]);

    // One day of interest is charged once and only once.
    state.day = 1;
    const accrual = accrueDailyInterest(state);
    expect(accrual.charges).toHaveLength(1);
    expect(accrual.totalInterest).toBeGreaterThan(0);
    expect(accrueDailyInterest(state).totalInterest).toBe(0);
    expect(getTotalDebt(state)).toBe(5_000);

    // Repay the full balance including interest, then the loan is paid.
    const loan = borrowed.loan!;
    const balance = loan.balance;
    const repaid = repayLoan(state, { loanId: loan.id, amount: balance, note: 'Pay off loan' });
    expect(repaid.ok).toBe(true);
    expect(repaid.loan?.status).toBe('paid');
    expect(getTotalDebt(state)).toBe(0);
    expect(getActiveLoans(state)).toHaveLength(0);
    expect(getLoanTotals(state).paidCount).toBe(1);
    expect(getLoanTotals(state).activeCount).toBe(0);
    expect(validateLoans(state)).toEqual([]);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);

    // Borrowing beyond the normal limit fails without changing cash.
    const before = state.money;
    const tooBig = borrowLoan(state, { amount: LOAN_RULES.maxLoan + 1 });
    expect(tooBig.ok).toBe(false);
    expect(state.money).toBe(before);
  });

  test('company value sums cash, resale, infrastructure and contracts, minus debt', () => {
    const breakdown = companyValueBreakdown({
      cash: 12_000,
      infrastructure: 8_000,
      contracts: [{ reward: 1_500 }, { value: 500 }, { reward: 9_999, status: 'failed' }],
      debt: 3_000,
    });
    expect(breakdown.cash).toBe(12_000);
    expect(breakdown.infrastructure).toBe(8_000);
    expect(breakdown.contracts).toBe(2_000);
    expect(breakdown.debt).toBe(3_000);
    expect(breakdown.total).toBe(12_000 + breakdown.resale + 8_000 + 2_000 - 3_000);
    expect(companyValue({ cash: 12_000, debt: 3_000 })).toBe(9_000);

    const state = plainGame();
    state.money = 20_000;
    const fromState = companyValueFromState(state);
    expect(fromState).toBeGreaterThanOrEqual(20_000);
    expect(Number.isFinite(fromState)).toBe(true);
  });

  test('contracts progress, pay and unlock on completion, and expire cleanly', () => {
    const state = plainGame();
    const opening = state.money;
    let contracts = createContractState();
    contracts = acceptContract(contracts, 'fuel_run', 0).state;
    const partial = recordContractProgress(contracts, { cargoId: 'fuel', units: 60, transport: 'truck' }, 2);
    expect(partial.completed).toEqual([]);
    const done = recordContractProgress(partial.state, { cargoId: 'fuel', units: 60, transport: 'truck' }, 4);
    expect(done.completed).toEqual([{ contractId: 'fuel_run', reward: 6_000, unlock: 'fuel_tanker' }]);
    applyContractEvents(state, done.events);
    expect(state.money).toBe(opening + 6_000);
    expect(state.unlocks.completedContracts).toContain('fuel_run');
    expect(state.unlocks.unlockedTypeIds).toContain('fuel_tanker');

    // Save round-trip and expiry of a second contract.
    let saved = acceptContract(done.state, 'sea_delivery', 5).state;
    saved = parseContractState(saveContractState(saved));
    expect(saved.active.map((contract) => contract.id)).toEqual(['sea_delivery']);
    const expired = expireContracts(saved, 100);
    expect(expired.events).toEqual([{ type: 'contract_failed', contractId: 'sea_delivery', day: 100 }]);
    expect(expired.state.failed).toEqual(['sea_delivery']);
    expect(expired.state.completed).toEqual(['fuel_run']);
    applyContractEvents(state, expired.events);
    expect(state.money).toBe(opening + 6_000);
  });

  test('economic cycles move demand, prices and payments through boom, normal and downturn', () => {
    const phases = new Set<EconomicCyclePhase>();
    for (let day = 0; day < 365; day += 5) phases.add(economicCycle(day).phase);
    expect([...phases].sort()).toEqual(['boom', 'downturn', 'normal']);

    const boom = economicCycleMultipliers('boom');
    const normal = economicCycleMultipliers('normal');
    const downturn = economicCycleMultipliers('downturn');
    expect(boom.demand).toBeGreaterThan(normal.demand);
    expect(boom.price).toBeGreaterThan(normal.price);
    expect(downturn.demand).toBeLessThan(normal.demand);
    expect(downturn.price).toBeLessThan(normal.price);
    const boomDay = economicCycleSeries(0, 365).find((entry) => entry.phase === 'boom')!.day;
    const downturnDay = economicCycleSeries(0, 365).find((entry) => entry.phase === 'downturn')!.day;
    expect(cycleProfitability(1_000, boomDay).profit).toBeGreaterThan(cycleProfitability(1_000, downturnDay).profit);

    // Deterministic: the same day gives the same cycle and multipliers.
    expect(economicCycle(123)).toEqual(economicCycle(123));
    expect(economicCycle(123).phase).toBe(economicCycle(123).phase);
    expect(economicCycleSeries(0, 365).length).toBeGreaterThan(0);
    expect(economicCycleSeries(0, 365).every((entry) => entry.phase === economicCycle(entry.day).phase)).toBe(true);

    // Cycles change demand, price and cargo payment without breaking profitability.
    const base = 1_000;
    expect(cycleDemand(base, boomDay)).toBeGreaterThan(cycleDemand(base, downturnDay));
    expect(cyclePrice(base, boomDay)).toBeGreaterThan(cyclePrice(base, downturnDay));
    expect(cycleCargoPayment(base, boomDay)).toBeGreaterThan(cycleCargoPayment(base, downturnDay));
    for (const day of [boomDay, downturnDay]) {
      expect(cycleCargoPayment(base, day)).toBeGreaterThan(0);
      expect(cycleProfitability(base, day).profit).toBeGreaterThan(0);
      expect(cycleProfitability(base, day).profitable).toBe(true);
    }
  });

  test('difficulty changes start values and pressure, never rules, costs or vehicle stats', () => {
    expect(DIFFICULTY_LEVELS).toEqual(['easy', 'normal', 'hard']);
    expect(DEFAULT_DIFFICULTY).toBe('normal');
    const starts = DIFFICULTY_LEVELS.map((level) => getDifficultyStart(level));
    expect(starts[0]!.startingMoney).toBeGreaterThan(starts[1]!.startingMoney);
    expect(starts[1]!.startingMoney).toBeGreaterThan(starts[2]!.startingMoney);
    expect(starts[0]!.loanRules.maxLoan).toBeGreaterThan(starts[1]!.loanRules.maxLoan);
    expect(starts[1]!.loanRules.maxLoan).toBeGreaterThan(starts[2]!.loanRules.maxLoan);
    expect(starts[0]!.rivalStrength).toBeLessThan(starts[1]!.rivalStrength);
    expect(starts[1]!.rivalStrength).toBeLessThan(starts[2]!.rivalStrength);
    expect(starts[0]!.eventPressure).toBeLessThan(starts[1]!.eventPressure);
    expect(starts[1]!.eventPressure).toBeLessThan(starts[2]!.eventPressure);

    // Rules, costs and vehicle stats stay the same at every level.
    for (const level of DIFFICULTY_LEVELS) {
      const profile = DIFFICULTY_PROFILES[level as DifficultyLevel];
      expect(profile.startingMoney).toBe(getDifficultyStart(level).startingMoney);
      expect(getDifficultyLoanRules(level).dailyInterestRate).toBe(LOAN_RULES.dailyInterestRate);
      expect(getRivalStrength(level)).toBe(profile.rivalStrength);
      expect(getEventPressure(level)).toBe(profile.eventPressure);
      expect(getRivalStartingCash(level)).toBe(Math.round(SETTINGS.startingMoney * profile.rivalStrength));
    }
    expect(COSTS.roadPerTile).toBeGreaterThan(0);
    expect(STAGE1_VEHICLE_TYPES[0]!.purchaseCost).toBe(3_000);
    expect(CARGO_CATALOG.length).toBeGreaterThan(0);

    const state = plainGame();
    expect(validateDifficulty(state)).toEqual([]);
    expect(getDifficulty(state)).toBe('normal');
    applyDifficulty(state, 'hard');
    expect(getDifficulty(state)).toBe('hard');
    expect(validateDifficulty(state)).toEqual([]);
    expect(validateDifficulty({ difficulty: 'nightmare' })).not.toEqual([]);
  });

  test('balance harness shows no cash trap, a viable start-to-late-game path and all four modes', () => {
    const result = runBalance();
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.years).toBe(5);
    expect(result.modeCoverage.sort()).toEqual(['boat', 'plane', 'train', 'truck']);
    expect(result.lanes.length).toBe(4);
    expect(result.chains.length).toBeGreaterThan(0);

    // No cash trap: every chain is profitable over 5 years and never goes below $0.
    for (const chain of result.chains) {
      expect(chain.profitable, `${chain.id} profitable`).toBe(true);
      expect(chain.cashTrap, `${chain.id} cash trap`).toBe(false);
      expect(chain.minCash, `${chain.id} min cash`).toBeGreaterThanOrEqual(0);
      expect(chain.profit5Years, `${chain.id} 5y profit`).toBeGreaterThan(0);
      expect(chain.cashAfter5Years).toBeGreaterThan(chain.upfrontCost);
    }

    // Every lane hits its mode target and has rows for each eligible mode.
    const winners = new Set<string>();
    for (const lane of result.lanes) {
      expect(lane.targetPassed, `${lane.id} target`).toBe(true);
      expect(lane.targetIssues).toEqual([]);
      expect(lane.winner).toBe(lane.expectedWinner);
      expect(lane.rows.length).toBeGreaterThan(0);
      winners.add(lane.winner!);
      const winnerRow = lane.rows.find((row) => row.mode === lane.winner);
      expect(winnerRow, `${lane.id} winner row`).toBeDefined();
      expect(winnerRow!.profitable, `${lane.id} winner profitable`).toBe(true);
      expect(winnerRow!.paybackMinutes).not.toBeNull();
      for (const row of lane.rows) {
        expect(Number.isFinite(row.dailyProfit)).toBe(true);
        expect(row.paybackMinutes === null || Number.isFinite(row.paybackMinutes)).toBe(true);
      }
    }
    expect([...winners].sort()).toEqual(['boat', 'plane', 'train', 'truck']);

    // Viable path from start to late game: start with normal cash, buy the first truck on
    // the short haul lane, reinvest profit for 5 years, then afford a late-game truck.
    const shortLane = result.lanes.find((lane) => lane.id === 'short_haul')!;
    const firstTruck = shortLane.rows.find((row) => row.mode === 'truck')!;
    expect(firstTruck.upfrontCost).toBeLessThan(SETTINGS.startingMoney);
    let cash = SETTINGS.startingMoney;
    let trucks = 0;
    let minCash = cash;
    const buy = (): void => {
      if (cash < firstTruck.upfrontCost || trucks >= 20) return;
      cash -= firstTruck.upfrontCost;
      trucks += 1;
    };
    buy();
    expect(trucks).toBe(1);
    for (let day = 0; day < result.days; day++) {
      cash += trucks * firstTruck.dailyProfit;
      if (cash < minCash) minCash = cash;
      buy();
    }
    expect(minCash).toBeGreaterThanOrEqual(0);
    expect(trucks).toBeGreaterThan(1);
    expect(cash).toBeGreaterThan(SETTINGS.startingMoney);
    const lateGameTruck = ALL_TRUCK_TYPES.find((type) => type.id === 'e_hauler')!;
    expect(cash).toBeGreaterThanOrEqual(lateGameTruck.purchaseCost);
    expect(lateGameTruck.era).toBe(4);

    // All four mode rosters exist for the economy balance (78 vehicle types).
    expect(ALL_TRUCK_TYPES.length + RAIL_VEHICLE_TYPES.length + AIRCRAFT_VEHICLE_TYPES.length + SHIP_VEHICLE_TYPES.length).toBe(78);
  });
});
