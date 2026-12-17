// Ledger and transaction history for one company. Plain TypeScript, no Three.js.
// Every income and expense is one LedgerEntry: { id, day, category, amount, refId, note }.
// Amounts are signed from the company cash view: income is positive, an expense is negative.
// Entries are appended in day order and take their id from GameState.nextId, the shared id
// counter, so ledger ids never collide with vehicles, stops or other saved objects.
//
// Two levels of recording:
// - recordCashEntry, recordIncome, recordExpense and the helpers below change
//   GameState.money and append the matching entry together. New economy code uses them, so
//   cash and ledger can never drift apart.
// - recordLedgerEntry appends an entry without touching money. Use it when another system
//   already moved the cash (build, buy, tick, delivery) and pass the exact cash delta as the
//   signed amount. Then opening cash plus the ledger total equals current cash; check it with
//   reconcileCash.
//
// Categories fix the sign: income categories need a positive amount, expense categories a
// negative amount. Save shape v8 validates the same entry fields in src/sim/save/v8.ts.

import type { GameState, LedgerEntry } from '../types';

export const LEDGER_CATEGORY_MAX = 40;
export const LEDGER_NOTE_MAX = 200;

export const INCOME_CATEGORIES = [
  'delivery',
  'vehicle_sale',
  'loan_received',
  'contract_reward',
  'other_income',
] as const;
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];

export const EXPENSE_CATEGORIES = [
  'road_build',
  'depot_build',
  'station_build',
  'infrastructure_build',
  'vehicle_purchase',
  'running_cost',
  'maintenance',
  'upgrade',
  'service',
  'loan_repayment',
  'loan_interest',
  'other_expense',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export type LedgerCategory = IncomeCategory | ExpenseCategory;
export type LedgerCategoryKind = 'income' | 'expense';

export const LEDGER_CATEGORIES: readonly LedgerCategory[] = [
  ...INCOME_CATEGORIES,
  ...EXPENSE_CATEGORIES,
];

export const BUILD_KINDS = ['road', 'depot', 'station', 'infrastructure'] as const;
export type BuildKind = (typeof BUILD_KINDS)[number];

// Default transaction text for each category when the caller gives no note.
export const DEFAULT_LEDGER_NOTES: Readonly<Record<LedgerCategory, string>> = {
  delivery: 'Delivery payment',
  vehicle_sale: 'Vehicle sale',
  loan_received: 'Loan received',
  contract_reward: 'Contract reward',
  other_income: 'Other income',
  road_build: 'Built road',
  depot_build: 'Built depot',
  station_build: 'Built truck stop',
  infrastructure_build: 'Built infrastructure',
  vehicle_purchase: 'Vehicle purchase',
  running_cost: 'Daily running cost',
  maintenance: 'Maintenance',
  upgrade: 'Upgrade',
  service: 'Vehicle service',
  loan_repayment: 'Loan repayment',
  loan_interest: 'Loan interest',
  other_expense: 'Other expense',
};

const BUILD_CATEGORIES: Readonly<Record<BuildKind, ExpenseCategory>> = {
  road: 'road_build',
  depot: 'depot_build',
  station: 'station_build',
  infrastructure: 'infrastructure_build',
};

const INCOME_CATEGORY_SET = new Set<string>(INCOME_CATEGORIES);
const EXPENSE_CATEGORY_SET = new Set<string>(EXPENSE_CATEGORIES);

export function isIncomeCategory(value: unknown): value is IncomeCategory {
  return typeof value === 'string' && INCOME_CATEGORY_SET.has(value);
}

export function isExpenseCategory(value: unknown): value is ExpenseCategory {
  return typeof value === 'string' && EXPENSE_CATEGORY_SET.has(value);
}

export function isLedgerCategory(value: unknown): value is LedgerCategory {
  return isIncomeCategory(value) || isExpenseCategory(value);
}

export function isBuildKind(value: unknown): value is BuildKind {
  return value === 'road' || value === 'depot' || value === 'station' || value === 'infrastructure';
}

export function categoryKind(category: LedgerCategory): LedgerCategoryKind {
  if (isIncomeCategory(category)) return 'income';
  if (isExpenseCategory(category)) return 'expense';
  throw new Error(`Unknown ledger category: ${String(category)}.`);
}

// --- Entry inputs ---

export interface LedgerEntryInput {
  category: LedgerCategory;
  // Signed cash change: positive for income, negative for an expense. Must not be zero.
  amount: number;
  // Reference to the thing that caused the line (vehicle, loan, contract, building). Default null.
  refId?: number | null;
  // Transaction text. Default: the category's default note. At most 200 characters.
  note?: string;
}

export interface IncomeInput {
  // Cash received. Must be a positive number.
  amount: number;
  refId?: number | null;
  note?: string;
}

export interface ExpenseInput {
  // Cost paid. Must be a positive number; it is stored as a negative amount.
  amount: number;
  refId?: number | null;
  note?: string;
}

// Inputs that must name the vehicle, loan or other object they belong to.
export interface ReferencedIncomeInput extends IncomeInput {
  refId: number;
}

export interface ReferencedExpenseInput extends ExpenseInput {
  refId: number;
}

export interface BuildExpenseInput extends ExpenseInput {
  kind: BuildKind;
}

// --- Low-level entry recording ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isInt(value) && value >= 1;
}

function normalizeRefId(refId: unknown): number | null {
  if (refId === undefined || refId === null) return null;
  if (!isPositiveInt(refId)) throw new Error('Ledger refId must be a positive integer or null.');
  return refId;
}

function requireRefId(refId: unknown): number {
  if (!isPositiveInt(refId)) throw new Error('Ledger entry reference must be a positive integer.');
  return refId;
}

function normalizeNote(note: unknown, fallback: string): string {
  if (note === undefined) return fallback;
  if (typeof note !== 'string') throw new Error('Ledger note must be a string.');
  if (note.length > LEDGER_NOTE_MAX) {
    throw new Error(`Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`);
  }
  return note;
}

function normalizeAmount(amount: unknown, label: string): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) {
    throw new Error(`${label} amount must be a finite number.`);
  }
  if (amount === 0) throw new Error(`${label} amount must not be zero.`);
  return amount;
}

interface EntryFields {
  category: LedgerCategory;
  amount: number;
  refId: number | null;
  note: string;
}

function validateEntryInput(input: LedgerEntryInput): EntryFields {
  const raw: unknown = input;
  if (!isRecord(raw)) throw new Error('Ledger entry must be an object.');
  const category = raw.category;
  if (!isLedgerCategory(category)) {
    throw new Error(`Unknown ledger category: ${String(category)}.`);
  }
  const amount = normalizeAmount(raw.amount, 'Ledger');
  const kind = categoryKind(category);
  if (kind === 'income' && amount < 0) {
    throw new Error(`Income category ${category} needs a positive amount.`);
  }
  if (kind === 'expense' && amount > 0) {
    throw new Error(`Expense category ${category} needs a negative amount.`);
  }
  return {
    category,
    amount,
    refId: normalizeRefId(raw.refId),
    note: normalizeNote(raw.note, DEFAULT_LEDGER_NOTES[category]),
  };
}

function checkStateForEntry(state: GameState): void {
  if (!isInt(state.day) || state.day < 0) {
    throw new Error('Game day must be a non-negative integer to record a ledger entry.');
  }
  if (!isPositiveInt(state.nextId)) {
    throw new Error('Game nextId must be a positive integer to record a ledger entry.');
  }
  if (!Array.isArray(state.ledger)) {
    throw new Error('Game state needs a ledger list to record an entry.');
  }
}

function appendEntry(state: GameState, fields: EntryFields): LedgerEntry {
  const entry: LedgerEntry = {
    id: state.nextId++,
    day: state.day,
    category: fields.category,
    amount: fields.amount,
    refId: fields.refId,
    note: fields.note,
  };
  state.ledger.push(entry);
  return entry;
}

// Append one ledger entry and take its id from GameState.nextId. Does not change cash.
// Use it when the cash change already happened and amount is the exact signed delta.
export function recordLedgerEntry(state: GameState, input: LedgerEntryInput): LedgerEntry {
  const fields = validateEntryInput(input);
  checkStateForEntry(state);
  return appendEntry(state, fields);
}

// Apply the signed amount to GameState.money and append the matching ledger entry.
export function recordCashEntry(state: GameState, input: LedgerEntryInput): LedgerEntry {
  const fields = validateEntryInput(input);
  checkStateForEntry(state);
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    throw new Error('Game cash must be a finite number to record a cash entry.');
  }
  const nextMoney = state.money + fields.amount;
  if (!Number.isFinite(nextMoney)) {
    throw new Error('Ledger cash entry would make cash invalid.');
  }
  const entry = appendEntry(state, fields);
  state.money = nextMoney;
  return entry;
}

// --- Generic income and expense recording ---

// Record income: add the positive amount to cash and append a positive ledger entry.
export function recordIncome(
  state: GameState,
  input: IncomeInput & { category: IncomeCategory },
): LedgerEntry {
  const raw: unknown = input;
  if (!isRecord(raw)) throw new Error('Ledger entry must be an object.');
  const category = raw.category;
  if (!isLedgerCategory(category)) {
    throw new Error(`Unknown ledger category: ${String(category)}.`);
  }
  if (!isIncomeCategory(category)) {
    throw new Error(`Category ${category} is not an income category.`);
  }
  const amount = normalizeAmount(raw.amount, 'Income');
  if (amount < 0) throw new Error('Income amount must be a positive number.');
  return recordCashEntry(state, {
    category,
    amount,
    refId: normalizeRefId(raw.refId),
    note: normalizeNote(raw.note, DEFAULT_LEDGER_NOTES[category]),
  });
}

// Record an expense: take the positive cost from cash and append a negative ledger entry.
export function recordExpense(
  state: GameState,
  input: ExpenseInput & { category: ExpenseCategory },
): LedgerEntry {
  const raw: unknown = input;
  if (!isRecord(raw)) throw new Error('Ledger entry must be an object.');
  const category = raw.category;
  if (!isLedgerCategory(category)) {
    throw new Error(`Unknown ledger category: ${String(category)}.`);
  }
  if (!isExpenseCategory(category)) {
    throw new Error(`Category ${category} is not an expense category.`);
  }
  const amount = normalizeAmount(raw.amount, 'Expense');
  if (amount < 0) throw new Error('Expense amount must be a positive cost.');
  return recordCashEntry(state, {
    category,
    amount: -amount,
    refId: normalizeRefId(raw.refId),
    note: normalizeNote(raw.note, DEFAULT_LEDGER_NOTES[category]),
  });
}

// --- Domain helpers: income ---

export function recordDeliveryIncome(state: GameState, input: ReferencedIncomeInput): LedgerEntry {
  return recordIncome(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'delivery',
  });
}

export function recordVehicleSale(state: GameState, input: ReferencedIncomeInput): LedgerEntry {
  return recordIncome(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'vehicle_sale',
  });
}

export function recordLoanBorrowed(state: GameState, input: ReferencedIncomeInput): LedgerEntry {
  return recordIncome(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'loan_received',
  });
}

export function recordContractReward(state: GameState, input: IncomeInput): LedgerEntry {
  return recordIncome(state, { ...input, category: 'contract_reward' });
}

export function recordOtherIncome(state: GameState, input: IncomeInput): LedgerEntry {
  return recordIncome(state, { ...input, category: 'other_income' });
}

// --- Domain helpers: expenses ---

export function recordBuildExpense(state: GameState, input: BuildExpenseInput): LedgerEntry {
  const raw: unknown = input;
  if (!isRecord(raw)) throw new Error('Ledger entry must be an object.');
  if (!isBuildKind(raw.kind)) throw new Error(`Unknown build kind: ${String(raw.kind)}.`);
  return recordExpense(state, {
    amount: input.amount,
    refId: input.refId,
    note: input.note,
    category: BUILD_CATEGORIES[raw.kind],
  });
}

export function recordVehiclePurchase(state: GameState, input: ReferencedExpenseInput): LedgerEntry {
  return recordExpense(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'vehicle_purchase',
  });
}

export function recordRunningCost(state: GameState, input: ReferencedExpenseInput): LedgerEntry {
  return recordExpense(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'running_cost',
  });
}

export function recordMaintenanceExpense(state: GameState, input: ExpenseInput): LedgerEntry {
  return recordExpense(state, { ...input, category: 'maintenance' });
}

export function recordUpgradeExpense(state: GameState, input: ExpenseInput): LedgerEntry {
  return recordExpense(state, { ...input, category: 'upgrade' });
}

export function recordServiceExpense(state: GameState, input: ExpenseInput): LedgerEntry {
  return recordExpense(state, { ...input, category: 'service' });
}

export function recordLoanRepayment(state: GameState, input: ReferencedExpenseInput): LedgerEntry {
  return recordExpense(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'loan_repayment',
  });
}

export function recordLoanInterest(state: GameState, input: ReferencedExpenseInput): LedgerEntry {
  return recordExpense(state, {
    amount: input.amount,
    refId: requireRefId(input.refId),
    note: input.note,
    category: 'loan_interest',
  });
}

export function recordOtherExpense(state: GameState, input: ExpenseInput): LedgerEntry {
  return recordExpense(state, { ...input, category: 'other_expense' });
}

// --- Queries and transaction history ---

export interface LedgerFilter {
  id?: number;
  // Inclusive first day.
  fromDay?: number;
  // Inclusive last day.
  toDay?: number;
  category?: LedgerCategory;
  // Match one reference, or null for entries without a reference.
  refId?: number | null;
  kind?: LedgerCategoryKind;
}

// Filter the ledger in append order. Returns a new list; entries are not changed.
export function filterLedger(ledger: readonly LedgerEntry[], filter: LedgerFilter = {}): LedgerEntry[] {
  return ledger.filter((entry) => {
    if (filter.id !== undefined && entry.id !== filter.id) return false;
    if (filter.fromDay !== undefined && entry.day < filter.fromDay) return false;
    if (filter.toDay !== undefined && entry.day > filter.toDay) return false;
    if (filter.category !== undefined && entry.category !== filter.category) return false;
    if (filter.refId !== undefined && entry.refId !== filter.refId) return false;
    if (filter.kind !== undefined) {
      if (filter.kind === 'income' && entry.amount <= 0) return false;
      if (filter.kind === 'expense' && entry.amount >= 0) return false;
    }
    return true;
  });
}

// The newest entries first, up to limit lines.
export function getRecentLedgerEntries(ledger: readonly LedgerEntry[], limit: number): LedgerEntry[] {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return [];
  const count = Math.floor(limit);
  if (count <= 0) return [];
  return ledger.slice(Math.max(0, ledger.length - count)).reverse();
}

// --- Totals ---

export interface LedgerTotals {
  count: number;
  // Sum of positive amounts.
  income: number;
  // Sum of negative amounts, shown as a positive cost.
  expenses: number;
  // income - expenses, the signed sum of amounts.
  net: number;
}

export interface CategoryTotal extends LedgerTotals {
  category: LedgerCategory;
}

export interface DayTotal extends LedgerTotals {
  day: number;
}

// Money totals in whole cents, so sums like 1.1 + 2.2 read as 3.3.
function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function accumulateTotals(entries: readonly LedgerEntry[]): {
  count: number;
  income: number;
  expenses: number;
} {
  let count = 0;
  let income = 0;
  let expenses = 0;
  for (const entry of entries) {
    count++;
    if (entry.amount > 0) income += entry.amount;
    else if (entry.amount < 0) expenses -= entry.amount;
  }
  return { count, income, expenses };
}

function finalizeTotals(raw: { count: number; income: number; expenses: number }): LedgerTotals {
  const income = roundCents(raw.income);
  const expenses = roundCents(raw.expenses);
  return { count: raw.count, income, expenses, net: roundCents(income - expenses) };
}

export function ledgerTotals(entries: readonly LedgerEntry[]): LedgerTotals {
  return finalizeTotals(accumulateTotals(entries));
}

// Per-category totals in canonical category order, only for categories with entries.
export function ledgerTotalsByCategory(entries: readonly LedgerEntry[]): CategoryTotal[] {
  const byCategory = new Map<string, LedgerEntry[]>();
  for (const entry of entries) {
    const list = byCategory.get(entry.category);
    if (list) list.push(entry);
    else byCategory.set(entry.category, [entry]);
  }
  const result: CategoryTotal[] = [];
  const added = new Set<string>();
  for (const category of LEDGER_CATEGORIES) {
    const list = byCategory.get(category);
    if (!list) continue;
    added.add(category);
    result.push({ category, ...finalizeTotals(accumulateTotals(list)) });
  }
  // Keep entries with a category from a newer save visible instead of dropping them.
  for (const [category, list] of byCategory) {
    if (added.has(category)) continue;
    result.push({
      category: category as LedgerCategory,
      ...finalizeTotals(accumulateTotals(list)),
    });
  }
  return result;
}

// Per-day totals in day order, only for days with entries.
export function ledgerTotalsByDay(entries: readonly LedgerEntry[]): DayTotal[] {
  const byDay = new Map<number, LedgerEntry[]>();
  for (const entry of entries) {
    const list = byDay.get(entry.day);
    if (list) list.push(entry);
    else byDay.set(entry.day, [entry]);
  }
  return [...byDay.keys()]
    .sort((a, b) => a - b)
    .map((day) => ({ day, ...finalizeTotals(accumulateTotals(byDay.get(day)!)) }));
}

// --- Cash reconciliation ---

export interface CashReconciliation {
  openingCash: number;
  currentCash: number;
  // Signed sum of all ledger amounts, in cents.
  ledgerTotal: number;
  // openingCash + ledgerTotal, in cents.
  expectedCash: number;
  // currentCash - expectedCash, in cents.
  difference: number;
  // True when the difference is at most half a cent (fractional daily costs can drift in floats).
  balanced: boolean;
}

export const CASH_RECONCILE_TOLERANCE = 0.005;

// Check that the ledger explains the cash change between openingCash and currentCash.
export function reconcileCash(
  ledger: readonly LedgerEntry[],
  openingCash: number,
  currentCash: number,
): CashReconciliation {
  if (typeof openingCash !== 'number' || !Number.isFinite(openingCash)) {
    throw new Error('Opening cash must be a finite number.');
  }
  if (typeof currentCash !== 'number' || !Number.isFinite(currentCash)) {
    throw new Error('Current cash must be a finite number.');
  }
  let total = 0;
  for (const entry of ledger) total += entry.amount;
  const expectedRaw = openingCash + total;
  const differenceRaw = currentCash - expectedRaw;
  return {
    openingCash,
    currentCash,
    ledgerTotal: roundCents(total),
    expectedCash: roundCents(expectedRaw),
    difference: roundCents(differenceRaw),
    balanced: Math.abs(differenceRaw) <= CASH_RECONCILE_TOLERANCE,
  };
}

// --- Validation ---

// Check ledger entries without a game state. Returns an empty list when the ledger is valid,
// otherwise one message per problem. With nextId, also checks that nextId is higher than
// every ledger id, the same rule the v8 save uses for the shared id counter.
export function validateLedger(ledger: unknown, nextId?: number): string[] {
  const errors: string[] = [];
  if (!Array.isArray(ledger)) return ['Ledger must be a list of entries.'];
  const ids = new Set<number>();
  let lastDay = -1;
  let maxId = 0;

  ledger.forEach((raw: unknown, index: number) => {
    const label = `Ledger entry ${index}`;
    if (!isRecord(raw)) {
      errors.push(`${label} must be an object.`);
      return;
    }

    if (!isPositiveInt(raw.id)) {
      errors.push(`${label} needs a positive integer id.`);
    } else if (ids.has(raw.id)) {
      errors.push(`${label} repeats id ${raw.id}.`);
    } else {
      ids.add(raw.id);
      if (raw.id > maxId) maxId = raw.id;
    }

    if (!isInt(raw.day) || raw.day < 0) {
      errors.push(`${label} needs a non-negative integer day.`);
    } else if (raw.day < lastDay) {
      errors.push(`${label} is dated before the entry before it.`);
    } else {
      lastDay = raw.day;
    }

    const category = raw.category;
    if (typeof category !== 'string' || category.length === 0) {
      errors.push(`${label} needs a category.`);
    } else if (category.length > LEDGER_CATEGORY_MAX) {
      errors.push(`${label} category is longer than ${LEDGER_CATEGORY_MAX} characters.`);
    } else if (!isLedgerCategory(category)) {
      errors.push(`${label} has unknown category ${category}.`);
    }

    const amount = raw.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0) {
      errors.push(`${label} needs a non-zero finite amount.`);
    } else if (isIncomeCategory(category) && amount < 0) {
      errors.push(`${label} income category ${category} needs a positive amount.`);
    } else if (isExpenseCategory(category) && amount > 0) {
      errors.push(`${label} expense category ${category} needs a negative amount.`);
    }

    if (raw.refId !== null && !isPositiveInt(raw.refId)) {
      errors.push(`${label} refId must be a positive integer or null.`);
    }

    if (typeof raw.note !== 'string') {
      errors.push(`${label} needs a text note.`);
    } else if (raw.note.length > LEDGER_NOTE_MAX) {
      errors.push(`${label} note is longer than ${LEDGER_NOTE_MAX} characters.`);
    }
  });

  if (nextId !== undefined) {
    if (!isPositiveInt(nextId)) {
      errors.push('nextId must be a positive integer.');
    } else if (maxId >= nextId) {
      errors.push(`nextId ${nextId} must be greater than the highest ledger id ${maxId}.`);
    }
  }

  return errors;
}
