import { describe, expect, test } from 'bun:test';
import { validateGameState } from '../../src/save';
import { SETTINGS } from '../../src/data/settings';
import {
  BUILD_KINDS,
  CASH_RECONCILE_TOLERANCE,
  DEFAULT_LEDGER_NOTES,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  LEDGER_CATEGORIES,
  LEDGER_CATEGORY_MAX,
  LEDGER_NOTE_MAX,
  categoryKind,
  filterLedger,
  getRecentLedgerEntries,
  isBuildKind,
  isExpenseCategory,
  isIncomeCategory,
  isLedgerCategory,
  ledgerTotals,
  ledgerTotalsByCategory,
  ledgerTotalsByDay,
  reconcileCash,
  recordBuildExpense,
  recordCashEntry,
  recordContractReward,
  recordDeliveryIncome,
  recordExpense,
  recordIncome,
  recordLedgerEntry,
  recordLoanBorrowed,
  recordLoanInterest,
  recordLoanRepayment,
  recordMaintenanceExpense,
  recordOtherExpense,
  recordOtherIncome,
  recordRunningCost,
  recordServiceExpense,
  recordUpgradeExpense,
  recordVehiclePurchase,
  recordVehicleSale,
  validateLedger,
  type LedgerCategory,
} from '../../src/sim/economy/ledger';
import { Simulation } from '../../src/sim/simulation';
import type { GameState, LedgerEntry } from '../../src/sim/types';

const SEED = 31337;

function plainState(sim: Simulation): GameState {
  return JSON.parse(JSON.stringify(sim.state)) as GameState;
}

function entry(
  overrides: Partial<LedgerEntry> & Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1,
    day: 0,
    category: 'delivery',
    amount: 100,
    refId: null,
    note: 'test entry',
    ...overrides,
  };
}

function expectThrows(fn: () => unknown, message: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toBe(message);
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeTile(sim: Simulation): { x: number; y: number } {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (isFreeLand(sim, x, y)) return { x, y };
    }
  }
  throw new Error('No free tile found');
}

describe('ECO-001 ledger and transaction history', () => {
  test('categories cover every income and expense with a default note', () => {
    expect(INCOME_CATEGORIES.length).toBe(5);
    expect(EXPENSE_CATEGORIES.length).toBe(12);
    expect(LEDGER_CATEGORIES.length).toBe(17);
    expect(new Set(LEDGER_CATEGORIES).size).toBe(17);

    for (const category of LEDGER_CATEGORIES) {
      expect(category.length).toBeGreaterThan(0);
      expect(category.length).toBeLessThanOrEqual(LEDGER_CATEGORY_MAX);
      expect(isLedgerCategory(category)).toBe(true);
      expect(typeof DEFAULT_LEDGER_NOTES[category]).toBe('string');
      expect(DEFAULT_LEDGER_NOTES[category].length).toBeGreaterThan(0);
      expect(DEFAULT_LEDGER_NOTES[category].length).toBeLessThanOrEqual(LEDGER_NOTE_MAX);
    }
    for (const category of INCOME_CATEGORIES) {
      expect(isIncomeCategory(category)).toBe(true);
      expect(isExpenseCategory(category)).toBe(false);
      expect(categoryKind(category)).toBe('income');
    }
    for (const category of EXPENSE_CATEGORIES) {
      expect(isExpenseCategory(category)).toBe(true);
      expect(isIncomeCategory(category)).toBe(false);
      expect(categoryKind(category)).toBe('expense');
    }
    expect(isLedgerCategory('bonus')).toBe(false);
    expect(isLedgerCategory('')).toBe(false);
    expect(isLedgerCategory(42)).toBe(false);
    expect(isLedgerCategory(null)).toBe(false);
    expect(isIncomeCategory('running_cost')).toBe(false);
    expect(isExpenseCategory('delivery')).toBe(false);
    expectThrows(() => categoryKind('bonus' as LedgerCategory), 'Unknown ledger category: bonus.');

    expect([...BUILD_KINDS]).toEqual(['road', 'depot', 'station', 'infrastructure']);
    for (const kind of BUILD_KINDS) expect(isBuildKind(kind)).toBe(true);
    expect(isBuildKind('bridge')).toBe(false);
    expect(isBuildKind('')).toBe(false);
  });

  test('recordLedgerEntry appends entries with day, category, reference and nextId ids', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const openingMoney = state.money;
    const firstId = state.nextId;

    const income = recordLedgerEntry(state, {
      category: 'delivery',
      amount: 350,
      refId: 12,
      note: 'Grain delivered',
    });
    expect(income).toEqual({
      id: firstId,
      day: 0,
      category: 'delivery',
      amount: 350,
      refId: 12,
      note: 'Grain delivered',
    });
    expect(state.ledger).toEqual([income]);
    expect(state.nextId).toBe(firstId + 1);
    expect(state.money).toBe(openingMoney);
    expect(validateGameState(state)).not.toBeNull();

    // Defaults: no reference, category default note, current game day.
    state.day = 4;
    const expense = recordLedgerEntry(state, {
      category: 'road_build',
      amount: -200,
      note: undefined,
    });
    expect(expense).toEqual({
      id: firstId + 1,
      day: 4,
      category: 'road_build',
      amount: -200,
      refId: null,
      note: 'Built road',
    });
    expect(state.nextId).toBe(firstId + 2);

    // An explicit empty note stays empty; fractional amounts are kept.
    const fractional = recordLedgerEntry(state, {
      category: 'running_cost',
      amount: -1.5,
      refId: 7,
      note: '',
    });
    expect(fractional.note).toBe('');
    expect(fractional.amount).toBe(-1.5);
    expect(fractional.refId).toBe(7);
    expect(state.ledger.length).toBe(3);
    expect(state.money).toBe(openingMoney);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();

    // Bad inputs throw before any change.
    const before = {
      money: state.money,
      nextId: state.nextId,
      ledger: JSON.stringify(state.ledger),
    };
    const badInputs: Array<[unknown, string]> = [
      [null, 'Ledger entry must be an object.'],
      [[], 'Ledger entry must be an object.'],
      [{ category: 'delivery', amount: 0 }, 'Ledger amount must not be zero.'],
      [{ category: 'delivery', amount: Number.NaN }, 'Ledger amount must be a finite number.'],
      [{ category: 'delivery', amount: Number.POSITIVE_INFINITY }, 'Ledger amount must be a finite number.'],
      [{ category: 'delivery', amount: '50' }, 'Ledger amount must be a finite number.'],
      [{ category: 'road_build', amount: 200 }, 'Expense category road_build needs a negative amount.'],
      [{ category: 'delivery', amount: -50 }, 'Income category delivery needs a positive amount.'],
      [{ category: 'bonus', amount: 10 }, 'Unknown ledger category: bonus.'],
      [{ category: '', amount: 10 }, 'Unknown ledger category: .'],
      [{ category: 'delivery', amount: 10, refId: 0 }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'delivery', amount: 10, refId: -1 }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'delivery', amount: 10, refId: 1.5 }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'delivery', amount: 10, refId: '7' }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'delivery', amount: 10, note: 42 }, 'Ledger note must be a string.'],
      [
        { category: 'delivery', amount: 10, note: 'x'.repeat(LEDGER_NOTE_MAX + 1) },
        `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`,
      ],
    ];
    for (const [input, message] of badInputs) {
      expectThrows(
        () => recordLedgerEntry(state, input as Parameters<typeof recordLedgerEntry>[1]),
        message,
      );
    }
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(JSON.stringify(state.ledger)).toBe(before.ledger);
    expect(state.ledger.length).toBe(3);

    // Exactly 200 characters is allowed.
    const longNote = recordLedgerEntry(state, {
      category: 'other_income',
      amount: 1,
      note: 'n'.repeat(LEDGER_NOTE_MAX),
    });
    expect(longNote.note.length).toBe(LEDGER_NOTE_MAX);
  });

  test('recordLedgerEntry needs a valid game day, nextId and ledger list', () => {
    const sim = Simulation.newGame(SEED);
    const badDay = { ...plainState(sim), day: -1 };
    expectThrows(
      () => recordLedgerEntry(badDay, { category: 'delivery', amount: 10 }),
      'Game day must be a non-negative integer to record a ledger entry.',
    );
    expect(badDay.ledger).toEqual([]);
    expect(badDay.nextId).toBe(plainState(sim).nextId);

    const fractionalDay = { ...plainState(sim), day: 1.5 };
    expectThrows(
      () => recordLedgerEntry(fractionalDay, { category: 'delivery', amount: 10 }),
      'Game day must be a non-negative integer to record a ledger entry.',
    );

    const badNextId = { ...plainState(sim), nextId: 0 };
    expectThrows(
      () => recordLedgerEntry(badNextId, { category: 'delivery', amount: 10 }),
      'Game nextId must be a positive integer to record a ledger entry.',
    );
    expect(badNextId.ledger).toEqual([]);

    const badLedger = { ...plainState(sim), ledger: null as unknown as LedgerEntry[] };
    expectThrows(
      () => recordLedgerEntry(badLedger, { category: 'delivery', amount: 10 }),
      'Game state needs a ledger list to record an entry.',
    );
    expect(badLedger.nextId).toBe(plainState(sim).nextId);
  });

  test('recordIncome and recordExpense move cash and ledger together for every category', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    const firstId = state.nextId;

    for (const category of INCOME_CATEGORIES) {
      const before = state.money;
      const line = recordIncome(state, { category, amount: 100, refId: 5, note: `test ${category}` });
      expect(line.category).toBe(category);
      expect(line.amount).toBe(100);
      expect(line.day).toBe(0);
      expect(line.refId).toBe(5);
      expect(line.note).toBe(`test ${category}`);
      expect(line.id).toBeGreaterThanOrEqual(firstId);
      expect(state.money).toBe(before + 100);
    }
    for (const category of EXPENSE_CATEGORIES) {
      const before = state.money;
      const line = recordExpense(state, { category, amount: 40, refId: 6 });
      expect(line.category).toBe(category);
      expect(line.amount).toBe(-40);
      expect(line.day).toBe(0);
      expect(line.refId).toBe(6);
      expect(line.note).toBe(DEFAULT_LEDGER_NOTES[category]);
      expect(state.money).toBe(before - 40);
    }

    expect(state.ledger.length).toBe(LEDGER_CATEGORIES.length);
    for (let i = 1; i < state.ledger.length; i++) {
      expect(state.ledger[i].id).toBe(state.ledger[i - 1].id + 1);
    }
    expect(state.nextId).toBe(firstId + LEDGER_CATEGORIES.length);
    expect(state.money).toBe(opening + 500 - 480);

    const totals = ledgerTotals(state.ledger);
    expect(totals).toEqual({ count: 17, income: 500, expenses: 480, net: 20 });
    const reconciled = reconcileCash(state.ledger, opening, state.money);
    expect(reconciled).toEqual({
      openingCash: opening,
      currentCash: opening + 20,
      ledgerTotal: 20,
      expectedCash: opening + 20,
      difference: 0,
      balanced: true,
    });
    expect(validateGameState(state)).not.toBeNull();

    // Invalid income and expense calls throw and change nothing.
    const before = {
      money: state.money,
      nextId: state.nextId,
      ledger: JSON.stringify(state.ledger),
    };
    const badIncome: Array<[unknown, string]> = [
      [null, 'Ledger entry must be an object.'],
      [{ category: 'bonus', amount: 10 }, 'Unknown ledger category: bonus.'],
      [{ category: 'road_build', amount: 10 }, 'Category road_build is not an income category.'],
      [{ category: 'delivery', amount: 0 }, 'Income amount must not be zero.'],
      [{ category: 'delivery', amount: -10 }, 'Income amount must be a positive number.'],
      [{ category: 'delivery', amount: Number.NaN }, 'Income amount must be a finite number.'],
      [{ category: 'delivery', amount: 10, refId: 0 }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'delivery', amount: 10, note: 5 }, 'Ledger note must be a string.'],
    ];
    for (const [input, message] of badIncome) {
      expectThrows(() => recordIncome(state, input as Parameters<typeof recordIncome>[1]), message);
    }
    const badExpense: Array<[unknown, string]> = [
      [null, 'Ledger entry must be an object.'],
      [{ category: 'bonus', amount: 10 }, 'Unknown ledger category: bonus.'],
      [{ category: 'delivery', amount: 10 }, 'Category delivery is not an expense category.'],
      [{ category: 'running_cost', amount: 0 }, 'Expense amount must not be zero.'],
      [{ category: 'running_cost', amount: -10 }, 'Expense amount must be a positive cost.'],
      [{ category: 'running_cost', amount: Number.POSITIVE_INFINITY }, 'Expense amount must be a finite number.'],
      [{ category: 'running_cost', amount: 10, refId: -2 }, 'Ledger refId must be a positive integer or null.'],
      [{ category: 'running_cost', amount: 10, note: [] }, 'Ledger note must be a string.'],
    ];
    for (const [input, message] of badExpense) {
      expectThrows(() => recordExpense(state, input as Parameters<typeof recordExpense>[1]), message);
    }
    expect(state.money).toBe(before.money);
    expect(state.nextId).toBe(before.nextId);
    expect(JSON.stringify(state.ledger)).toBe(before.ledger);

    // Cash-coupled low-level entry checks sign and state cash.
    const cashBefore = state.money;
    const directIncome = recordCashEntry(state, { category: 'loan_received', amount: 250, refId: 9 });
    expect(directIncome.amount).toBe(250);
    expect(state.money).toBe(cashBefore + 250);
    const directExpense = recordCashEntry(state, { category: 'loan_interest', amount: -75, refId: 9 });
    expect(directExpense.amount).toBe(-75);
    expect(state.money).toBe(cashBefore + 175);
    expectThrows(
      () => recordCashEntry(state, { category: 'loan_received', amount: -10 }),
      'Income category loan_received needs a positive amount.',
    );
    expectThrows(
      () => recordCashEntry(state, { category: 'loan_interest', amount: 10 }),
      'Expense category loan_interest needs a negative amount.',
    );
    expectThrows(
      () => recordCashEntry(state, { category: 'loan_interest', amount: 0 }),
      'Ledger amount must not be zero.',
    );

    const nextBeforeCashError = state.nextId;
    const ledgerBeforeCashError = state.ledger.length;
    const badCash = { ...plainState(sim), money: Number.NaN };
    const badCashLedger = JSON.stringify(badCash.ledger);
    expectThrows(
      () => recordCashEntry(badCash, { category: 'delivery', amount: 10 }),
      'Game cash must be a finite number to record a cash entry.',
    );
    expect(JSON.stringify(badCash.ledger)).toBe(badCashLedger);
    expect(badCash.nextId).toBe(nextBeforeCashError);
    const overflowCash = { ...plainState(sim), money: Number.MAX_VALUE };
    expectThrows(
      () => recordCashEntry(overflowCash, { category: 'delivery', amount: Number.MAX_VALUE }),
      'Ledger cash entry would make cash invalid.',
    );
    expect(JSON.stringify(overflowCash.ledger)).toBe(badCashLedger);
    expect(overflowCash.nextId).toBe(nextBeforeCashError);
    expect(state.nextId).toBe(nextBeforeCashError);
    expect(state.ledger.length).toBe(ledgerBeforeCashError);
  });

  test('tests cover delivery, build, running cost and loan entries', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    state.day = 3;

    // Delivery income.
    const delivery = recordDeliveryIncome(state, {
      amount: 480,
      refId: 11,
      note: 'Delivered 8 grain to Mill',
    });
    expect(delivery).toMatchObject({
      day: 3,
      category: 'delivery',
      amount: 480,
      refId: 11,
      note: 'Delivered 8 grain to Mill',
    });
    expect(state.money).toBe(opening + 480);

    // Build expenses: road, depot, truck stop and general infrastructure.
    const road = recordBuildExpense(state, { kind: 'road', amount: 400, note: 'Built 2 road tiles' });
    expect(road).toMatchObject({
      day: 3,
      category: 'road_build',
      amount: -400,
      refId: null,
      note: 'Built 2 road tiles',
    });
    const depot = recordBuildExpense(state, { kind: 'depot', amount: 800, refId: 21 });
    expect(depot).toMatchObject({
      category: 'depot_build',
      amount: -800,
      refId: 21,
      note: 'Built depot',
    });
    const station = recordBuildExpense(state, { kind: 'station', amount: 200, refId: 22 });
    expect(station).toMatchObject({
      category: 'station_build',
      amount: -200,
      refId: 22,
      note: 'Built truck stop',
    });
    const infrastructure = recordBuildExpense(state, {
      kind: 'infrastructure',
      amount: 5_000,
      refId: 23,
      note: 'Built rail track',
    });
    expect(infrastructure).toMatchObject({
      category: 'infrastructure_build',
      amount: -5_000,
      refId: 23,
      note: 'Built rail track',
    });

    // Running cost.
    const running = recordRunningCost(state, { amount: 2, refId: 11 });
    expect(running).toMatchObject({
      day: 3,
      category: 'running_cost',
      amount: -2,
      refId: 11,
      note: 'Daily running cost',
    });

    // Loan entries: borrow, interest and repayment all reference the loan.
    const borrowed = recordLoanBorrowed(state, { amount: 10_000, refId: 31 });
    expect(borrowed).toMatchObject({
      category: 'loan_received',
      amount: 10_000,
      refId: 31,
      note: 'Loan received',
    });
    const interest = recordLoanInterest(state, { amount: 125, refId: 31 });
    expect(interest).toMatchObject({
      category: 'loan_interest',
      amount: -125,
      refId: 31,
      note: 'Loan interest',
    });
    const repaid = recordLoanRepayment(state, {
      amount: 2_500,
      refId: 31,
      note: 'Loan 31 first payment',
    });
    expect(repaid).toMatchObject({
      category: 'loan_repayment',
      amount: -2_500,
      refId: 31,
      note: 'Loan 31 first payment',
    });

    expect(state.ledger.length).toBe(9);
    expect(filterLedger(state.ledger, { category: 'delivery' }).length).toBe(1);
    expect(
      filterLedger(state.ledger, {
        category: 'road_build',
      }),
    ).toEqual([road]);
    expect(filterLedger(state.ledger, { refId: 11 })).toEqual([delivery, running]);
    expect(filterLedger(state.ledger, { refId: 31 })).toEqual([borrowed, interest, repaid]);
    expect(
      filterLedger(state.ledger, { category: 'depot_build' }).map((e) => e.amount),
    ).toEqual([-800]);
    expect(
      filterLedger(state.ledger, { category: 'station_build' }).map((e) => e.amount),
    ).toEqual([-200]);

    // Cash and ledger totals match.
    expect(state.money).toBe(50000 + 480 - 400 - 800 - 200 - 5_000 - 2 + 10_000 - 125 - 2_500);
    expect(state.money).toBe(51_453);
    const totals = ledgerTotals(state.ledger);
    expect(totals).toEqual({ count: 9, income: 10_480, expenses: 9_027, net: 1_453 });
    expect(state.money - opening).toBe(totals.net);
    const reconciled = reconcileCash(state.ledger, opening, state.money);
    expect(reconciled.balanced).toBe(true);
    expect(reconciled.ledgerTotal).toBe(1_453);
    expect(reconciled.expectedCash).toBe(51_453);
    expect(reconciled.difference).toBe(0);
    expect(ledgerTotalsByDay(state.ledger)).toEqual([
      { day: 3, count: 9, income: 10_480, expenses: 9_027, net: 1_453 },
    ]);
    expect(validateGameState(state)).not.toBeNull();

    // Every referenced helper needs a positive reference and a positive amount.
    const beforeErrors = {
      money: state.money,
      nextId: state.nextId,
      ledger: JSON.stringify(state.ledger),
    };
    const refMessage = 'Ledger entry reference must be a positive integer.';
    const refErrors: Array<[() => unknown, string]> = [
      [() => recordDeliveryIncome(state, { amount: 100, refId: 0 }), refMessage],
      [() => recordVehicleSale(state, { amount: 100, refId: -3 }), refMessage],
      [() => recordLoanBorrowed(state, { amount: 100, refId: 1.5 }), refMessage],
      [() => recordRunningCost(state, { amount: 2, refId: 0 }), refMessage],
      [() => recordVehiclePurchase(state, { amount: 2, refId: 1.5 }), refMessage],
      [() => recordLoanRepayment(state, { amount: 2, refId: 0 }), refMessage],
      [() => recordLoanInterest(state, { amount: 2, refId: -9 }), refMessage],
      [
        () => recordRunningCost(state, { amount: 2 } as Parameters<typeof recordRunningCost>[1]),
        refMessage,
      ],
      [
        () => recordDeliveryIncome(state, { amount: 0, refId: 11 }),
        'Income amount must not be zero.',
      ],
      [
        () => recordRunningCost(state, { amount: -2, refId: 11 }),
        'Expense amount must be a positive cost.',
      ],
      [
        () => recordBuildExpense(state, { kind: 'bridge' as never, amount: 100 }),
        'Unknown build kind: bridge.',
      ],
      [
        () => recordBuildExpense(state, { kind: 'road', amount: 0 }),
        'Expense amount must not be zero.',
      ],
      [() => recordBuildExpense(state, null as never), 'Ledger entry must be an object.'],
    ];
    for (const [fn, message] of refErrors) expectThrows(fn, message);
    expect(state.money).toBe(beforeErrors.money);
    expect(state.nextId).toBe(beforeErrors.nextId);
    expect(JSON.stringify(state.ledger)).toBe(beforeErrors.ledger);

    // Remaining helpers map to their categories and signs.
    const sold = recordVehicleSale(state, { amount: 2_400, refId: 11 });
    expect(sold).toMatchObject({ category: 'vehicle_sale', amount: 2_400, refId: 11 });
    const reward = recordContractReward(state, { amount: 1_500, note: 'First contract' });
    expect(reward).toMatchObject({
      category: 'contract_reward',
      amount: 1_500,
      refId: null,
      note: 'First contract',
    });
    const otherIncome = recordOtherIncome(state, { amount: 25 });
    expect(otherIncome).toMatchObject({ category: 'other_income', amount: 25, refId: null });
    const purchase = recordVehiclePurchase(state, { amount: 3_000, refId: 14 });
    expect(purchase).toMatchObject({ category: 'vehicle_purchase', amount: -3_000, refId: 14 });
    const maintenance = recordMaintenanceExpense(state, { amount: 75, refId: 5 });
    expect(maintenance).toMatchObject({ category: 'maintenance', amount: -75, refId: 5 });
    const upgrade = recordUpgradeExpense(state, { amount: 300, refId: 5 });
    expect(upgrade).toMatchObject({ category: 'upgrade', amount: -300, refId: 5 });
    const service = recordServiceExpense(state, { amount: 120, refId: 11 });
    expect(service).toMatchObject({ category: 'service', amount: -120, refId: 11 });
    const otherExpense = recordOtherExpense(state, { amount: 10 });
    expect(otherExpense).toMatchObject({ category: 'other_expense', amount: -10, refId: null });

    const categories = new Set(state.ledger.map((line) => line.category));
    for (const category of LEDGER_CATEGORIES) expect(categories.has(category)).toBe(true);
    expect(state.ledger.length).toBe(17);
    const finalTotals = ledgerTotals(state.ledger);
    expect(finalTotals.net).toBe(state.money - opening);
    expect(reconcileCash(state.ledger, opening, state.money).balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
  });

  test('records real simulation cash changes and reconciles them', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;

    // Build a road, a depot, a truck stop and buy the legacy truck through the real core.
    const roadTile = findFreeTile(sim);
    let before = state.money;
    expect(sim.buildRoad(roadTile.x, roadTile.y).ok).toBe(true);
    const roadLine = recordLedgerEntry(state, {
      category: 'road_build',
      amount: state.money - before,
      note: 'Built road tile',
    });
    expect(roadLine.amount).toBe(-200);
    expect(roadLine.day).toBe(0);
    expect(roadLine.refId).toBeNull();

    let depotTile: { x: number; y: number } | null = null;
    for (let y = 0; y < sim.size && !depotTile; y++) {
      for (let x = 0; x < sim.size; x++) {
        if (isFreeLand(sim, x, y)) {
          depotTile = { x, y };
          break;
        }
      }
    }
    if (!depotTile) throw new Error('No depot tile found');
    before = state.money;
    expect(sim.buildDepot(depotTile.x, depotTile.y, 0).ok).toBe(true);
    const depot = sim.depotAt(depotTile.x, depotTile.y)!;
    const depotLine = recordLedgerEntry(state, {
      category: 'depot_build',
      amount: state.money - before,
      refId: depot.id,
      note: 'Built depot',
    });
    expect(depotLine.amount).toBe(-800);
    expect(depotLine.refId).toBe(depot.id);

    const stationTile = findFreeTile(sim);
    before = state.money;
    expect(sim.buildStation(stationTile.x, stationTile.y, 0).ok).toBe(true);
    const station = sim.stationAt(stationTile.x, stationTile.y)!;
    const stationLine = recordLedgerEntry(state, {
      category: 'station_build',
      amount: state.money - before,
      refId: station.id,
    });
    expect(stationLine.amount).toBe(-200);
    expect(stationLine.refId).toBe(station.id);
    expect(stationLine.note).toBe('Built truck stop');

    before = state.money;
    expect(sim.buyTruck(roadTile.x, roadTile.y).ok).toBe(true);
    const truck = state.truck!;
    const purchaseLine = recordLedgerEntry(state, {
      category: 'vehicle_purchase',
      amount: state.money - before,
      refId: truck.id,
      note: `Bought ${truck.name}`,
    });
    expect(purchaseLine.amount).toBe(-3_000);
    expect(purchaseLine.refId).toBe(truck.id);

    // One full game day ticks the daily running cost and charges the one-tile road upkeep.
    before = state.money;
    for (let k = 0; k < SETTINGS.ticksPerDay; k++) sim.tick();
    expect(state.day).toBe(1);
    const cents = (value: number): number => Math.round(value * 100) / 100;
    const dayDelta = cents(state.money - before);
    expect(dayDelta).toBe(-2.05);
    const upkeepLine = state.ledger.find((entry) => entry.category === 'maintenance');
    expect(upkeepLine).toMatchObject({
      day: 1,
      category: 'maintenance',
      amount: -0.05,
      refId: null,
    });
    const runningLine = recordLedgerEntry(state, {
      category: 'running_cost',
      amount: -2,
      refId: truck.id,
    });
    expect(runningLine).toMatchObject({
      day: 1,
      category: 'running_cost',
      amount: -2,
      refId: truck.id,
    });

    // Delivery income on day 1.
    const deliveryLine = recordDeliveryIncome(state, {
      amount: 650,
      refId: truck.id,
      note: 'Delivered goods',
    });
    expect(deliveryLine.day).toBe(1);
    expect(deliveryLine.amount).toBe(650);

    expect(state.ledger.length).toBe(7);
    expect(cents(state.money)).toBe(opening - 200 - 800 - 200 - 3_000 - 2 - 0.05 + 650);
    expect(cents(state.money)).toBe(46_447.95);
    const totals = ledgerTotals(state.ledger);
    expect(totals.count).toBe(7);
    expect(totals.income).toBe(650);
    expect(cents(totals.expenses)).toBe(4_202.05);
    expect(cents(totals.net)).toBe(-3_552.05);
    expect(cents(state.money - opening)).toBe(cents(totals.net));
    const reconciled = reconcileCash(state.ledger, opening, state.money);
    expect(reconciled.openingCash).toBe(opening);
    expect(reconciled.currentCash).toBe(state.money);
    expect(cents(reconciled.ledgerTotal)).toBe(-3_552.05);
    expect(reconciled.expectedCash).toBeCloseTo(state.money, 6);
    expect(cents(reconciled.difference)).toBe(0);
    expect(reconciled.balanced).toBe(true);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
  });

  test('filters, recent entries and per-category and per-day totals', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;

    // Day 0.
    const delivery0 = recordDeliveryIncome(state, { amount: 400, refId: 11 });
    const road0 = recordBuildExpense(state, { kind: 'road', amount: 200 });
    const running0 = recordRunningCost(state, { amount: 2, refId: 11 });
    // Day 1.
    state.day = 1;
    const delivery1 = recordDeliveryIncome(state, { amount: 600, refId: 12 });
    const loan1 = recordLoanBorrowed(state, { amount: 5_000, refId: 31 });
    // Day 2.
    state.day = 2;
    const interest2 = recordLoanInterest(state, { amount: 50, refId: 31 });
    const sale2 = recordVehicleSale(state, { amount: 2_400, refId: 12 });
    // Day 5 (days 3 and 4 stay empty).
    state.day = 5;
    const road5 = recordBuildExpense(state, { kind: 'road', amount: 1_000, note: 'Road line' });

    const ledger = state.ledger;
    expect(ledger).toEqual([
      delivery0,
      road0,
      running0,
      delivery1,
      loan1,
      interest2,
      sale2,
      road5,
    ]);
    expect(ledger.length).toBe(8);

    // filterLedger returns a new list in append order.
    const all = filterLedger(ledger);
    expect(all).toEqual(ledger);
    expect(all).not.toBe(ledger);
    expect(filterLedger(ledger).length).toBe(8);

    expect(filterLedger(ledger, { fromDay: 1 })).toEqual([
      delivery1,
      loan1,
      interest2,
      sale2,
      road5,
    ]);
    expect(filterLedger(ledger, { toDay: 1 })).toEqual([
      delivery0,
      road0,
      running0,
      delivery1,
      loan1,
    ]);
    expect(filterLedger(ledger, { fromDay: 1, toDay: 2 })).toEqual([
      delivery1,
      loan1,
      interest2,
      sale2,
    ]);
    expect(filterLedger(ledger, { fromDay: 3 })).toEqual([road5]);
    expect(filterLedger(ledger, { fromDay: 2, toDay: 1 })).toEqual([]);
    expect(filterLedger(ledger, { category: 'delivery' })).toEqual([delivery0, delivery1]);
    expect(filterLedger(ledger, { category: 'road_build' })).toEqual([road0, road5]);
    expect(filterLedger(ledger, { category: 'loan_received' })).toEqual([loan1]);
    expect(filterLedger(ledger, { category: 'service' })).toEqual([]);
    expect(filterLedger(ledger, { refId: 12 })).toEqual([delivery1, sale2]);
    expect(filterLedger(ledger, { refId: 31 })).toEqual([loan1, interest2]);
    expect(filterLedger(ledger, { refId: null })).toEqual([road0, road5]);
    expect(filterLedger(ledger, { refId: 999 })).toEqual([]);
    expect(filterLedger(ledger, { kind: 'income' })).toEqual([
      delivery0,
      delivery1,
      loan1,
      sale2,
    ]);
    expect(filterLedger(ledger, { kind: 'expense' })).toEqual([
      road0,
      running0,
      interest2,
      road5,
    ]);
    expect(filterLedger(ledger, { fromDay: 1, toDay: 2, kind: 'income' })).toEqual([
      delivery1,
      loan1,
      sale2,
    ]);
    expect(filterLedger(ledger, { category: 'road_build', toDay: 0 })).toEqual([road0]);
    expect(filterLedger(ledger, { id: road0.id })).toEqual([road0]);
    expect(filterLedger(ledger, { id: -1 })).toEqual([]);

    // Recent entries: newest first, limit clamped.
    expect(getRecentLedgerEntries(ledger, 3)).toEqual([road5, sale2, interest2]);
    expect(getRecentLedgerEntries(ledger, 1)).toEqual([road5]);
    expect(getRecentLedgerEntries(ledger, 2.9)).toEqual([road5, sale2]);
    expect(getRecentLedgerEntries(ledger, 100)).toEqual([...ledger].reverse());
    expect(getRecentLedgerEntries(ledger, 0)).toEqual([]);
    expect(getRecentLedgerEntries(ledger, -5)).toEqual([]);
    expect(getRecentLedgerEntries(ledger, Number.NaN)).toEqual([]);
    expect(getRecentLedgerEntries([], 5)).toEqual([]);
    expect(ledger.map((line) => line.id)).toEqual([
      delivery0.id,
      road0.id,
      running0.id,
      delivery1.id,
      loan1.id,
      interest2.id,
      sale2.id,
      road5.id,
    ]);

    // Totals.
    expect(ledgerTotals(ledger)).toEqual({
      count: 8,
      income: 8_400,
      expenses: 1_252,
      net: 7_148,
    });
    expect(ledgerTotals([])).toEqual({ count: 0, income: 0, expenses: 0, net: 0 });
    expect(state.money).toBe(50_000 + 7_148);
    expect(reconcileCash(ledger, 50_000, state.money).balanced).toBe(true);

    expect(ledgerTotalsByCategory(ledger)).toEqual([
      { category: 'delivery', count: 2, income: 1_000, expenses: 0, net: 1_000 },
      { category: 'vehicle_sale', count: 1, income: 2_400, expenses: 0, net: 2_400 },
      { category: 'loan_received', count: 1, income: 5_000, expenses: 0, net: 5_000 },
      { category: 'road_build', count: 2, income: 0, expenses: 1_200, net: -1_200 },
      { category: 'running_cost', count: 1, income: 0, expenses: 2, net: -2 },
      { category: 'loan_interest', count: 1, income: 0, expenses: 50, net: -50 },
    ]);
    expect(ledgerTotalsByCategory([])).toEqual([]);

    expect(ledgerTotalsByDay(ledger)).toEqual([
      { day: 0, count: 3, income: 400, expenses: 202, net: 198 },
      { day: 1, count: 2, income: 5_600, expenses: 0, net: 5_600 },
      { day: 2, count: 2, income: 2_400, expenses: 50, net: 2_350 },
      { day: 5, count: 1, income: 0, expenses: 1_000, net: -1_000 },
    ]);
    expect(ledgerTotalsByDay([])).toEqual([]);

    // A category from a newer save stays visible at the end of the category totals.
    const future = {
      id: 99_999,
      day: 5,
      category: 'future_tax',
      amount: -12.5,
      refId: null,
      note: '',
    } as unknown as LedgerEntry;
    const withFuture = ledgerTotalsByCategory([...ledger, future]);
    expect(withFuture.length).toBe(7);
    expect(withFuture[6]).toEqual({
      category: 'future_tax',
      count: 1,
      income: 0,
      expenses: 12.5,
      net: -12.5,
    });
  });

  test('fractional running costs sum cleanly in totals and reconcile', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    recordRunningCost(state, { amount: 1.1, refId: 1 });
    recordRunningCost(state, { amount: 2.2, refId: 1 });
    expect(state.ledger.length).toBe(2);
    const totals = ledgerTotals(state.ledger);
    expect(totals.income).toBe(0);
    expect(totals.expenses).toBe(3.3);
    expect(totals.net).toBe(-3.3);
    const reconciled = reconcileCash(state.ledger, opening, state.money);
    expect(reconciled.balanced).toBe(true);
    expect(reconciled.ledgerTotal).toBe(-3.3);
    expect(reconciled.expectedCash).toBe(opening - 3.3);
    expect(reconciled.difference).toBe(0);
    expect(validateLedger(state.ledger, state.nextId)).toEqual([]);
    expect(validateGameState(state)).not.toBeNull();
  });

  test('reconcileCash reports balanced and unbalanced cash with half-cent tolerance', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    recordDeliveryIncome(state, { amount: 500, refId: 1 });
    recordBuildExpense(state, { kind: 'road', amount: 200 });
    recordRunningCost(state, { amount: 1.1, refId: 1 });
    recordRunningCost(state, { amount: 2.2, refId: 1 });
    const ledger = state.ledger;
    const current = state.money;

    const balanced = reconcileCash(ledger, opening, current);
    expect(balanced).toEqual({
      openingCash: opening,
      currentCash: current,
      ledgerTotal: 296.7,
      expectedCash: opening + 296.7,
      difference: 0,
      balanced: true,
    });

    const shortByTen = reconcileCash(ledger, opening, current - 10);
    expect(shortByTen.balanced).toBe(false);
    expect(shortByTen.difference).toBe(-10);
    expect(shortByTen.expectedCash).toBe(opening + 296.7);
    expect(shortByTen.ledgerTotal).toBe(296.7);

    const overByCent = reconcileCash(ledger, opening, current + 0.01);
    expect(overByCent.balanced).toBe(false);
    expect(overByCent.difference).toBe(0.01);

    const missingExpenses = reconcileCash(ledger.slice(0, 2), opening, current);
    expect(missingExpenses.balanced).toBe(false);
    expect(missingExpenses.ledgerTotal).toBe(300);
    expect(missingExpenses.difference).toBe(-3.3);

    const extraExpense = reconcileCash(ledger, opening, current + 50);
    expect(extraExpense.balanced).toBe(false);
    expect(extraExpense.difference).toBe(50);

    // Float drift from 0.1 + 0.2 stays within half a cent.
    const drifted = reconcileCash(
      [
        { id: 1, day: 0, category: 'running_cost', amount: -0.1, refId: 1, note: '' },
        { id: 2, day: 0, category: 'running_cost', amount: -0.2, refId: 1, note: '' },
      ],
      100,
      100 - 0.1 - 0.2,
    );
    expect(drifted.balanced).toBe(true);
    expect(drifted.ledgerTotal).toBe(-0.3);
    expect(drifted.difference).toBe(0);

    // Tolerance boundary: 0.004 off is balanced, 0.01 off is not.
    expect(reconcileCash(ledger, opening, opening + 296.7 + 0.004).balanced).toBe(true);
    expect(reconcileCash(ledger, opening, opening + 296.7 + 0.01).balanced).toBe(false);
    expect(CASH_RECONCILE_TOLERANCE).toBe(0.005);

    expectThrows(
      () => reconcileCash(ledger, Number.NaN, current),
      'Opening cash must be a finite number.',
    );
    expectThrows(
      () => reconcileCash(ledger, opening, Number.POSITIVE_INFINITY),
      'Current cash must be a finite number.',
    );
  });

  test('validateLedger accepts recorded entries and reports broken ones', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    recordDeliveryIncome(state, { amount: 100, refId: 1 });
    recordBuildExpense(state, { kind: 'road', amount: 200 });
    const ledger = state.ledger;

    expect(validateLedger([])).toEqual([]);
    expect(validateLedger(ledger)).toEqual([]);
    expect(validateLedger(ledger, state.nextId)).toEqual([]);
    expect(validateLedger('not a ledger')).toEqual(['Ledger must be a list of entries.']);
    expect(validateLedger(null)).toEqual(['Ledger must be a list of entries.']);
    expect(validateLedger(ledger, ledger[1].id)).toEqual([
      `nextId ${ledger[1].id} must be greater than the highest ledger id ${ledger[1].id}.`,
    ]);
    expect(validateLedger(ledger, 0)).toEqual(['nextId must be a positive integer.']);
    expect(validateLedger(ledger, 1.5)).toEqual(['nextId must be a positive integer.']);

    const single = (bad: Record<string, unknown>): string[] => validateLedger([bad]);
    expect(single(entry())).toEqual([]);
    expect(single(entry({ refId: 5, amount: -200, category: 'road_build' }))).toEqual([]);

    expect(validateLedger([null])).toEqual(['Ledger entry 0 must be an object.']);
    expect(validateLedger(['x'])).toEqual(['Ledger entry 0 must be an object.']);

    const expectSingleError = (bad: Record<string, unknown>, text: string): void => {
      const errors = single(bad);
      expect(errors.length).toBe(1);
      expect(errors[0]).toContain(text);
    };
    expectSingleError(entry({ id: 0 }), 'Ledger entry 0 needs a positive integer id.');
    expectSingleError(entry({ id: 1.5 }), 'Ledger entry 0 needs a positive integer id.');
    expectSingleError(entry({ id: '1' }), 'Ledger entry 0 needs a positive integer id.');
    expectSingleError(entry({ day: -1 }), 'Ledger entry 0 needs a non-negative integer day.');
    expectSingleError(entry({ day: 1.5 }), 'Ledger entry 0 needs a non-negative integer day.');
    expectSingleError(entry({ day: '0' }), 'Ledger entry 0 needs a non-negative integer day.');
    expectSingleError(entry({ category: '' }), 'Ledger entry 0 needs a category.');
    expectSingleError(entry({ category: 5 }), 'Ledger entry 0 needs a category.');
    expectSingleError(
      entry({ category: 'x'.repeat(LEDGER_CATEGORY_MAX + 1) }),
      `Ledger entry 0 category is longer than ${LEDGER_CATEGORY_MAX} characters.`,
    );
    expectSingleError(entry({ category: 'bonus' }), 'Ledger entry 0 has unknown category bonus.');
    expectSingleError(entry({ amount: 0 }), 'Ledger entry 0 needs a non-zero finite amount.');
    expectSingleError(entry({ amount: Number.NaN }), 'Ledger entry 0 needs a non-zero finite amount.');
    expectSingleError(
      entry({ amount: Number.POSITIVE_INFINITY }),
      'Ledger entry 0 needs a non-zero finite amount.',
    );
    expectSingleError(entry({ amount: '100' }), 'Ledger entry 0 needs a non-zero finite amount.');
    expectSingleError(
      entry({ amount: -100, category: 'delivery' }),
      'Ledger entry 0 income category delivery needs a positive amount.',
    );
    expectSingleError(
      entry({ amount: 100, category: 'running_cost' }),
      'Ledger entry 0 expense category running_cost needs a negative amount.',
    );
    expectSingleError(entry({ refId: 0 }), 'Ledger entry 0 refId must be a positive integer or null.');
    expectSingleError(entry({ refId: -3 }), 'Ledger entry 0 refId must be a positive integer or null.');
    expectSingleError(entry({ refId: 1.5 }), 'Ledger entry 0 refId must be a positive integer or null.');
    expectSingleError(entry({ refId: '5' }), 'Ledger entry 0 refId must be a positive integer or null.');
    expectSingleError(
      entry({ refId: undefined }),
      'Ledger entry 0 refId must be a positive integer or null.',
    );
    expectSingleError(entry({ note: 12 }), 'Ledger entry 0 needs a text note.');
    expectSingleError(entry({ note: undefined }), 'Ledger entry 0 needs a text note.');
    expectSingleError(
      entry({ note: 'x'.repeat(LEDGER_NOTE_MAX + 1) }),
      `Ledger entry 0 note is longer than ${LEDGER_NOTE_MAX} characters.`,
    );

    // Duplicate ids and day order are checked across entries.
    const first = entry({ id: 1, day: 0 });
    const second = entry({ id: 2, day: 2 });
    const before = entry({ id: 3, day: 1 });
    expect(validateLedger([first, second, before])).toEqual([
      'Ledger entry 2 is dated before the entry before it.',
    ]);
    expect(validateLedger([first, { ...first }])).toEqual(['Ledger entry 1 repeats id 1.']);
    expect(validateLedger([first, second, { ...second }])).toEqual([
      'Ledger entry 2 repeats id 2.',
    ]);
    expect(validateLedger([entry({ id: 1, day: 4 }), entry({ id: 2, day: 4 })])).toEqual([]);

    // One entry can have several problems; all are reported.
    const many = validateLedger([
      { id: 0, day: -1, category: 'nope', amount: 0, refId: 0, note: 12 },
    ]);
    expect(many).toEqual([
      'Ledger entry 0 needs a positive integer id.',
      'Ledger entry 0 needs a non-negative integer day.',
      'Ledger entry 0 has unknown category nope.',
      'Ledger entry 0 needs a non-zero finite amount.',
      'Ledger entry 0 refId must be a positive integer or null.',
      'Ledger entry 0 needs a text note.',
    ]);

    // Sign and category tolerate the ledger module; v8 save validation checks the structure.
    const plain = plainState(sim);
    expect(validateGameState(plain)).not.toBeNull();
    expect(validateLedger(plain.ledger, plain.nextId)).toEqual([]);
    const brokenNote = plainState(sim);
    brokenNote.ledger[0].note = 'x'.repeat(LEDGER_NOTE_MAX + 1);
    expect(validateLedger(brokenNote.ledger).length).toBe(1);
    expect(validateGameState(brokenNote)).toBeNull();
    const brokenRef = plainState(sim);
    (brokenRef.ledger[0] as unknown as Record<string, unknown>).refId = 0;
    expect(validateLedger(brokenRef.ledger).length).toBe(1);
    expect(validateGameState(brokenRef)).toBeNull();
  });

  test('ledger saves and loads through v8 and keeps totals matched after load', () => {
    const sim = Simulation.newGame(SEED);
    const state = sim.state;
    const opening = state.money;
    recordBuildExpense(state, { kind: 'road', amount: 400, note: 'Built 2 road tiles' });
    recordDeliveryIncome(state, { amount: 420, refId: 1 });
    state.day = 1;
    recordRunningCost(state, { amount: 2, refId: 1 });
    recordLoanBorrowed(state, { amount: 10_000, refId: 31 });
    recordLoanInterest(state, { amount: 125, refId: 31 });
    state.day = 2;
    recordLoanRepayment(state, { amount: 2_500, refId: 31 });
    recordVehicleSale(state, { amount: 2_400, refId: 1 });
    recordRunningCost(state, { amount: 1.5, refId: 1 });

    expect(state.ledger.length).toBe(8);
    expect(state.money).toBe(opening + 420 + 10_000 - 400 - 2 - 125 - 2_500 + 2_400 - 1.5);
    const totalsBeforeSave = ledgerTotals(state.ledger);
    expect(totalsBeforeSave.net).toBe(9_791.5);

    const plain = plainState(sim);
    expect(validateGameState(plain)).not.toBeNull();
    expect(validateLedger(plain.ledger, plain.nextId)).toEqual([]);
    expect(plain.ledger).toEqual(state.ledger);
    expect(plain.ledger.length).toBe(8);
    expect(plain.money).toBe(state.money);
    expect(plain.nextId).toBe(state.nextId);
    expect(plain.company.cash).toBe(opening);
    expect(reconcileCash(plain.ledger, opening, plain.money)).toMatchObject({
      balanced: true,
      ledgerTotal: 9_791.5,
      expectedCash: opening + 9_791.5,
      difference: 0,
    });
    expect(plain.ledger.map((line) => line.day)).toEqual([0, 0, 1, 1, 1, 2, 2, 2]);
    expect(plain.ledger.map((line) => line.category)).toEqual([
      'road_build',
      'delivery',
      'running_cost',
      'loan_received',
      'loan_interest',
      'loan_repayment',
      'vehicle_sale',
      'running_cost',
    ]);
    expect(plain.ledger.every((line) => line.refId === null || line.refId > 0)).toBe(true);

    // Load into a fresh simulation and keep recording.
    const restored = Simulation.newGame(SEED);
    restored.loadState(plain);
    expect(restored.state.ledger).toEqual(plain.ledger);
    expect(restored.state.money).toBe(plain.money);
    expect(restored.state.nextId).toBe(plain.nextId);
    expect(validateGameState(restored.state)).not.toBeNull();
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    expect(ledgerTotals(restored.state.ledger)).toEqual(totalsBeforeSave);
    expect(reconcileCash(restored.state.ledger, opening, restored.state.money).balanced).toBe(true);

    restored.state.day = 3;
    const nextIdBefore = restored.state.nextId;
    const moneyBeforeEntry = restored.state.money;
    const next = recordDeliveryIncome(restored.state, { amount: 300, refId: 1 });
    expect(next.id).toBe(nextIdBefore);
    expect(next.day).toBe(3);
    expect(restored.state.nextId).toBe(nextIdBefore + 1);
    expect(restored.state.ledger.length).toBe(9);
    expect(restored.state.money).toBe(moneyBeforeEntry + 300);
    expect(validateGameState(restored.state)).not.toBeNull();
    expect(validateLedger(restored.state.ledger, restored.state.nextId)).toEqual([]);
    const afterLoadTotals = ledgerTotals(restored.state.ledger);
    expect(afterLoadTotals.net).toBe(10_091.5);
    expect(restored.state.money - opening).toBe(afterLoadTotals.net);
    expect(reconcileCash(restored.state.ledger, opening, restored.state.money).balanced).toBe(true);

    // A second round trip keeps the new entry and stays valid.
    const plainAgain = plainState(restored);
    expect(validateGameState(plainAgain)).not.toBeNull();
    expect(validateLedger(plainAgain.ledger, plainAgain.nextId)).toEqual([]);
    expect(plainAgain.ledger[8]).toEqual(next);
    expect(reconcileCash(plainAgain.ledger, opening, plainAgain.money).balanced).toBe(true);
  });
});
