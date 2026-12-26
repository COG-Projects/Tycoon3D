// Company loans and daily interest for the economy lane. Plain TypeScript, no Three.js.
//
// Money rules follow docs/GAME_DESIGN.md section 7:
// - A loan is whole dollars: borrow adds the principal to GameState.money, repayment takes it
//   from cash. Interest accrues once per game day on the outstanding balance and is paid from
//   cash, so every action updates cash and the ledger together (ECO-001 categories
//   loan_received, loan_repayment and loan_interest, with the loan ID as refId).
// - Limits: per-loan minimum and maximum, a maximum total outstanding debt and a maximum
//   number of active loans. LOAN_RULES holds the defaults; callers can pass partial rules.
// - A loan starts on the current game day. accrueDailyInterest(state) charges each active loan
//   for every full day since its last interest day, so it is safe to call every tick on day
//   rollover or less often: a second call on the same day charges nothing.
// - The cash part of a daily interest charge stops at the whole dollars on hand; the unpaid
//   part is added to the loan balance (capitalized), so cash never goes below zero and no
//   interest is lost.
//
// Save shape: v8 GameState has no typed loans field yet. The loan book is stored on the state
// as the optional extra root field `loans` (Loan[]), and every loan ID comes from
// GameState.nextId. v8 validation preserves extra fields and JSON saves keep them, so loans
// round-trip through Simulation.loadState today. CompanyState.debt (a real v8 field) always
// mirrors the outstanding principal. A later save-bump card can promote `loans` to GameState.
//
// Live loans (ECO-013): the finance panel calls activateLiveLoans(state) when it opens. The
// core tick then charges interest on every live day rollover through accrueLiveLoanInterest.
// States without the live flag (library-only tests and tools) keep manual accrual and do not
// change on tick. Borrow limits follow the state's difficulty level (normal when absent);
// explicit rules passed in options override the difficulty limits.

import { DIFFICULTY_PROFILES, type DifficultyLevel } from '../../data/economy/difficulty';
import type { GameState, LedgerEntry } from '../types';
import {
  LEDGER_NOTE_MAX,
  recordLoanBorrowed,
  recordLoanInterest,
  recordLoanRepayment,
} from './ledger';

export interface LoanRules {
  // Smallest single loan, whole dollars.
  minLoan: number;
  // Largest single loan, whole dollars.
  maxLoan: number;
  // Most total outstanding principal across active loans, whole dollars.
  maxDebt: number;
  // Most active loans at once.
  maxActiveLoans: number;
  // Interest per game day as a fraction of the balance, for example 0.001 = 0.1% per day.
  dailyInterestRate: number;
}

export const LOAN_RULES: Readonly<LoanRules> = {
  minLoan: 500,
  maxLoan: 10_000,
  maxDebt: 20_000,
  maxActiveLoans: 3,
  dailyInterestRate: 0.001,
};

export interface LoanOptions {
  // Partial override of LOAN_RULES for borrow actions.
  rules?: Partial<LoanRules>;
}

export type LoanStatus = 'active' | 'paid';

// One company loan. Paid loans stay in the list as history.
export interface Loan {
  id: number;
  // Amount borrowed, whole dollars.
  principal: number;
  // Outstanding balance, whole dollars: remaining principal plus capitalized unpaid interest.
  // 0 when paid.
  balance: number;
  // Interest per game day as a fraction of the balance, fixed when the loan is taken.
  dailyRate: number;
  // Game day the loan was taken.
  takenDay: number;
  // Interest has been charged through this game day. Starts at takenDay.
  lastInterestDay: number;
  // Total interest paid so far, whole dollars.
  interestPaid: number;
  // Total repaid so far, whole dollars. Each repayment lowers the balance, so after
  // capitalized interest it can pass the original principal.
  principalRepaid: number;
  status: LoanStatus;
  // Game day the loan was fully repaid, or null while active.
  closedDay: number | null;
}

export interface BorrowLoanRequest {
  amount: number;
  note?: string;
}

export interface RepayLoanRequest {
  loanId: number;
  amount: number;
  note?: string;
}

export interface LoanActionResult {
  ok: boolean;
  error?: string;
  // The loan after the action (borrow or repay).
  loan?: Loan;
  // Ledger line appended by the action or check preview amount.
  entry?: LedgerEntry;
  // Whole-dollar amount of the borrow or repayment.
  amount?: number;
}

export interface LoanInterestCharge {
  loanId: number;
  // Game days of interest in this charge.
  days: number;
  // Whole dollars paid; 0 when the whole charge is capitalized.
  amount: number;
}

export interface LoanAccrualResult {
  charges: LoanInterestCharge[];
  totalInterest: number;
  entries: LedgerEntry[];
}

export interface LoanTotals {
  activeCount: number;
  paidCount: number;
  // Sum of all loan principals ever borrowed.
  principalBorrowed: number;
  // Sum of balances of active loans.
  principalOutstanding: number;
  // Sum of principal repaid across all loans.
  principalRepaid: number;
  // Sum of interest paid across all loans.
  interestPaid: number;
}

// The loan book, live flag and difficulty live on the state as optional extra root fields
// until the save schema owns them (difficulty is the ECO-009 field).
type LoanHolder = GameState & { loans?: unknown; liveLoans?: unknown; difficulty?: unknown };

// --- Internal helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isWholeNumber(value) && value >= 1;
}

function fail(error: string): LoanActionResult {
  return { ok: false, error };
}

// Live loan list without attaching an empty one. Throws when the field is not a list.
function readLoans(state: GameState): Loan[] {
  const raw: unknown = (state as LoanHolder).loans;
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('Loans must be a list.');
  return raw as Loan[];
}

// Loan list for a mutating action, attached on first use.
function loanArray(state: GameState): Loan[] {
  const holder = state as LoanHolder;
  const raw: unknown = holder.loans;
  if (raw === undefined) {
    const loans: Loan[] = [];
    holder.loans = loans;
    return loans;
  }
  if (!Array.isArray(raw)) throw new Error('Loans must be a list.');
  return raw as Loan[];
}

// ECO-002 loan rules for the difficulty stored on the state. Unknown levels throw, the
// same rule as getDifficulty; an absent level uses normal, matching the shared defaults.
function rulesForDifficulty(state: unknown): LoanRules {
  const holder = isRecord(state) ? (state as unknown as LoanHolder) : undefined;
  const raw = holder?.difficulty;
  if (raw === undefined) {
    return { ...LOAN_RULES };
  }
  if (typeof raw !== 'string' || !Object.prototype.hasOwnProperty.call(DIFFICULTY_PROFILES, raw)) {
    throw new Error(`Unknown difficulty: ${String(raw)}.`);
  }
  const limits = DIFFICULTY_PROFILES[raw as DifficultyLevel].loanLimits;
  return {
    minLoan: limits.minLoan,
    maxLoan: limits.maxLoan,
    maxDebt: limits.maxDebt,
    maxActiveLoans: limits.maxActiveLoans,
    dailyInterestRate: LOAN_RULES.dailyInterestRate,
  };
}

// The loan rules a game state currently follows (its difficulty limits and the shared rate).
export function getLoanRulesForState(state: GameState): LoanRules {
  return { ...rulesForDifficulty(state) };
}

function resolveRules(state: unknown, options: LoanOptions = {}): LoanRules {
  const custom: unknown = options.rules;
  if (custom !== undefined && !isRecord(custom)) {
    throw new Error('Loan rules must be an object.');
  }
  const raw = { ...rulesForDifficulty(state), ...(isRecord(custom) ? custom : {}) } as Record<string, unknown>;
  const { minLoan, maxLoan, maxDebt, maxActiveLoans, dailyInterestRate } = raw;
  if (!isPositiveInt(minLoan)) {
    throw new Error('Loan rules minLoan must be a positive whole number.');
  }
  if (!isWholeNumber(maxLoan) || maxLoan < minLoan) {
    throw new Error('Loan rules maxLoan must be a whole number of at least minLoan.');
  }
  if (!isWholeNumber(maxDebt) || maxDebt < 0) {
    throw new Error('Loan rules maxDebt must be a non-negative whole number.');
  }
  if (!isPositiveInt(maxActiveLoans)) {
    throw new Error('Loan rules maxActiveLoans must be a positive whole number.');
  }
  if (
    typeof dailyInterestRate !== 'number' ||
    !Number.isFinite(dailyInterestRate) ||
    dailyInterestRate < 0 ||
    dailyInterestRate > 1
  ) {
    throw new Error('Loan rules dailyInterestRate must be between 0 and 1.');
  }
  return { minLoan, maxLoan, maxDebt, maxActiveLoans, dailyInterestRate };
}

function resolveOptionRules(
  state: GameState,
  options: LoanOptions = {},
): { ok: true; rules: LoanRules } | { ok: false; error: string } {
  try {
    return { ok: true, rules: resolveRules(state, options) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function checkNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

// Ledger and cash state needed before an action so a failed ledger write never leaves a
// partial change.
function checkStateReady(state: GameState, purpose: string): string | null {
  if (!isRecord(state)) return 'Game state must be an object.';
  if (!Array.isArray(state.ledger)) {
    return `Game state needs a ledger list to ${purpose}.`;
  }
  if (!isWholeNumber(state.day) || state.day < 0) {
    return 'Game day must be a non-negative integer to record a ledger entry.';
  }
  if (!isPositiveInt(state.nextId)) {
    return 'Game nextId must be a positive integer to record a ledger entry.';
  }
  if (typeof state.money !== 'number' || !Number.isFinite(state.money)) {
    return 'Game cash must be a finite number to record a cash entry.';
  }
  return null;
}

function syncCompanyDebt(state: GameState): void {
  let debt = 0;
  for (const loan of readLoans(state)) {
    if (isRecord(loan) && loan.status === 'active' && typeof loan.balance === 'number') {
      debt += loan.balance;
    }
  }
  if (isRecord(state.company)) state.company.debt = debt;
}

// --- Borrow ---

interface BorrowPlan {
  ok: true;
  amount: number;
  note: string | undefined;
}

function planBorrow(
  state: GameState,
  request: BorrowLoanRequest,
  rules: LoanRules,
): BorrowPlan | { ok: false; error: string } {
  const raw: unknown = request;
  if (!isRecord(raw)) return { ok: false, error: 'Loan request must be an object.' };
  const amount = raw.amount;
  if (!isWholeNumber(amount)) {
    return { ok: false, error: 'Loan amount must be a whole number of dollars.' };
  }
  if (amount < rules.minLoan) {
    return { ok: false, error: `Loan amount must be at least $${rules.minLoan}.` };
  }
  if (amount > rules.maxLoan) {
    return { ok: false, error: `Loan amount can be at most $${rules.maxLoan}.` };
  }
  const noteError = checkNote(raw.note);
  if (noteError) return { ok: false, error: noteError };

  const stateError = checkStateReady(state, 'record a loan');
  if (stateError) return { ok: false, error: stateError };

  let loans: Loan[];
  try {
    loans = readLoans(state);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  let activeCount = 0;
  let debt = 0;
  for (const loan of loans) {
    if (isRecord(loan) && loan.status === 'active') {
      activeCount++;
      if (typeof loan.balance === 'number') debt += loan.balance;
    }
  }
  if (activeCount >= rules.maxActiveLoans) {
    return {
      ok: false,
      error: `You can have at most ${rules.maxActiveLoans} active loans.`,
    };
  }
  if (debt + amount > rules.maxDebt) {
    return { ok: false, error: `Total debt cannot pass $${rules.maxDebt}.` };
  }
  return {
    ok: true,
    amount,
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

// Check a borrow request without changing cash, loans or the ledger. Returns the amount when
// the request fits the loan rules.
export function checkBorrowLoan(
  state: GameState,
  request: BorrowLoanRequest,
  options: LoanOptions = {},
): LoanActionResult {
  const resolved = resolveOptionRules(state, options);
  if (!resolved.ok) return fail(resolved.error);
  const plan = planBorrow(state, request, resolved.rules);
  if (!plan.ok) return fail(plan.error);
  return { ok: true, amount: plan.amount };
}

// Take a loan: add the whole-dollar amount to GameState.money, append a loan_received ledger
// entry and add the loan to the loan book. Company debt mirrors the new outstanding principal.
export function borrowLoan(
  state: GameState,
  request: BorrowLoanRequest,
  options: LoanOptions = {},
): LoanActionResult {
  const resolved = resolveOptionRules(state, options);
  if (!resolved.ok) return fail(resolved.error);
  const rules = resolved.rules;
  const plan = planBorrow(state, request, rules);
  if (!plan.ok) return fail(plan.error);

  let loans: Loan[];
  try {
    loans = loanArray(state);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const id = state.nextId++;
  const loan: Loan = {
    id,
    principal: plan.amount,
    balance: plan.amount,
    dailyRate: rules.dailyInterestRate,
    takenDay: state.day,
    lastInterestDay: state.day,
    interestPaid: 0,
    principalRepaid: 0,
    status: 'active',
    closedDay: null,
  };
  let entry: LedgerEntry;
  try {
    entry = recordLoanBorrowed(state, { amount: plan.amount, refId: id, note: plan.note });
  } catch (error) {
    // The plan checked the entry fields, so this is unexpected. Restore the id counter.
    state.nextId = id;
    return fail(error instanceof Error ? error.message : String(error));
  }
  loans.push(loan);
  syncCompanyDebt(state);
  return { ok: true, loan, entry, amount: plan.amount };
}

// --- Repay ---

interface RepayPlan {
  ok: true;
  loan: Loan;
  amount: number;
  note: string | undefined;
}

function planRepay(
  state: GameState,
  request: RepayLoanRequest,
): RepayPlan | { ok: false; error: string } {
  const raw: unknown = request;
  if (!isRecord(raw)) return { ok: false, error: 'Loan repayment request must be an object.' };
  if (!isPositiveInt(raw.loanId)) {
    return { ok: false, error: 'Loan ID must be a positive integer.' };
  }
  const loanId = raw.loanId;
  const amount = raw.amount;
  if (!isWholeNumber(amount)) {
    return { ok: false, error: 'Repayment amount must be a whole number of dollars.' };
  }
  if (amount < 1) {
    return { ok: false, error: 'Repayment amount must be at least $1.' };
  }
  const noteError = checkNote(raw.note);
  if (noteError) return { ok: false, error: noteError };

  const stateError = checkStateReady(state, 'record a loan repayment');
  if (stateError) return { ok: false, error: stateError };

  let loans: Loan[];
  try {
    loans = readLoans(state);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  const loan = loans.find((candidate) => isRecord(candidate) && candidate.id === loanId);
  if (!loan) return { ok: false, error: `Unknown loan: ${loanId}.` };
  if (loan.status === 'paid' || loan.balance <= 0) {
    return { ok: false, error: `Loan ${loanId} is already paid off.` };
  }
  if (amount > loan.balance) {
    return {
      ok: false,
      error: `Repayment cannot exceed the remaining balance of $${loan.balance}.`,
    };
  }
  if (state.money < amount) {
    return { ok: false, error: `Not enough money to repay $${amount}.` };
  }
  return {
    ok: true,
    loan,
    amount,
    note: typeof raw.note === 'string' ? raw.note : undefined,
  };
}

// Check a repayment without changing cash, loans or the ledger.
export function checkRepayLoan(state: GameState, request: RepayLoanRequest): LoanActionResult {
  const plan = planRepay(state, request);
  if (!plan.ok) return fail(plan.error);
  return { ok: true, amount: plan.amount };
}

// Repay part or all of a loan: take the whole-dollar amount from GameState.money and append a
// loan_repayment ledger entry. The loan is marked paid when its balance reaches zero.
export function repayLoan(state: GameState, request: RepayLoanRequest): LoanActionResult {
  const plan = planRepay(state, request);
  if (!plan.ok) return fail(plan.error);
  const { loan, amount, note } = plan;
  const entry = recordLoanRepayment(state, { amount, refId: loan.id, note });
  loan.balance -= amount;
  loan.principalRepaid += amount;
  if (loan.balance === 0) {
    loan.status = 'paid';
    loan.closedDay = state.day;
  }
  syncCompanyDebt(state);
  return { ok: true, loan, entry, amount };
}

// --- Daily interest ---

// Whole dollars of interest one active loan pays for one game day. A zero rate pays nothing;
// a positive rate pays at least $1 so every active loan accrues every day.
export function getDailyInterest(balance: number, dailyRate: number): number {
  if (!Number.isFinite(balance) || balance <= 0) return 0;
  if (!Number.isFinite(dailyRate) || dailyRate <= 0) return 0;
  return Math.max(1, Math.round(balance * dailyRate));
}

// Charge daily interest for every full day since each active loan's last interest day.
// The cash payment stops at the whole dollars on hand (fractional cents stay in cash); the
// unpaid part joins the loan balance (capitalized). Each loan with a positive paid part gets
// one loan_interest ledger entry at the current game day and one charge in the result; a fully
// capitalized charge books no entry. Calling it again on the same day charges nothing. Paid
// loans are skipped.
export function accrueDailyInterest(state: GameState): LoanAccrualResult {
  const result: LoanAccrualResult = { charges: [], totalInterest: 0, entries: [] };
  const stateError = checkStateReady(state, 'accrue loan interest');
  if (stateError) throw new Error(stateError);
  const loans = readLoans(state);
  for (const loan of loans) {
    if (!isRecord(loan) || loan.status !== 'active' || typeof loan.balance !== 'number') continue;
    if (loan.balance <= 0) continue;
    const lastDay = loan.lastInterestDay;
    if (!isWholeNumber(lastDay) || lastDay < 0 || lastDay > state.day) {
      throw new Error(`Loan ${String(loan.id)} has an invalid last interest day.`);
    }
    const days = state.day - lastDay;
    if (days <= 0) continue;
    const rate = typeof loan.dailyRate === 'number' ? loan.dailyRate : 0;
    const perDay = getDailyInterest(loan.balance, rate);
    if (perDay <= 0) {
      loan.lastInterestDay = state.day;
      continue;
    }
    const amount = perDay * days;
    // ECO-026: pay only whole dollars that cash on hand can cover; the rest is capitalized.
    const cash = Math.max(0, state.money);
    const paid = Math.min(amount, Math.floor(cash));
    const unpaid = amount - paid;
    const note = days === 1 ? 'Daily loan interest' : `Loan interest for ${days} days`;
    if (paid > 0) {
      const entry = recordLoanInterest(state, { amount: paid, refId: loan.id, note });
      result.entries.push(entry);
    }
    if (unpaid > 0) loan.balance += unpaid;
    loan.interestPaid += paid;
    loan.lastInterestDay = state.day;
    result.charges.push({ loanId: loan.id, days, amount: paid });
    result.totalInterest += paid;
  }
  // Capitalized interest raises the active balances, so company debt mirrors the new total.
  syncCompanyDebt(state);
  return result;
}

// --- Live loans ---

// True after the live finance panel has taken ownership of this state's loan book.
export function areLiveLoansActive(state: unknown): boolean {
  return isRecord(state) && (state as unknown as LoanHolder).liveLoans === true;
}

// Mark a state as live for loan interest: the core tick then charges daily interest on every
// day rollover. The finance panel calls this when it opens; library-only tests do not.
export function activateLiveLoans(state: GameState): void {
  if (!isRecord(state)) throw new Error('Game state must be an object.');
  (state as unknown as LoanHolder).liveLoans = true;
}

// Called by the core tick on day rollover. States without the live flag stay unchanged, so
// library-only callers that run accrueDailyInterest themselves keep the same behavior.
export function accrueLiveLoanInterest(state: GameState): LoanAccrualResult {
  if (!areLiveLoansActive(state)) return { charges: [], totalInterest: 0, entries: [] };
  return accrueDailyInterest(state);
}

// --- Queries ---

// The loan book, oldest first. Returns an empty list when no loan was ever taken.
export function getLoans(state: GameState): Loan[] {
  return readLoans(state);
}

export function getLoan(state: GameState, loanId: number): Loan | null {
  if (!isPositiveInt(loanId)) return null;
  return readLoans(state).find((loan) => isRecord(loan) && loan.id === loanId) ?? null;
}

export function getActiveLoans(state: GameState): Loan[] {
  return readLoans(state).filter((loan) => isRecord(loan) && loan.status === 'active');
}

// Total outstanding principal across active loans. Matches CompanyState.debt.
export function getTotalDebt(state: GameState): number {
  let total = 0;
  for (const loan of getActiveLoans(state)) {
    if (typeof loan.balance === 'number') total += loan.balance;
  }
  return total;
}

export function getLoanTotals(state: GameState): LoanTotals {
  const totals: LoanTotals = {
    activeCount: 0,
    paidCount: 0,
    principalBorrowed: 0,
    principalOutstanding: 0,
    principalRepaid: 0,
    interestPaid: 0,
  };
  for (const loan of readLoans(state)) {
    if (!isRecord(loan)) continue;
    if (typeof loan.principal === 'number') totals.principalBorrowed += loan.principal;
    if (typeof loan.principalRepaid === 'number') totals.principalRepaid += loan.principalRepaid;
    if (typeof loan.interestPaid === 'number') totals.interestPaid += loan.interestPaid;
    if (loan.status === 'active') {
      totals.activeCount++;
      if (typeof loan.balance === 'number') totals.principalOutstanding += loan.balance;
    } else {
      totals.paidCount++;
    }
  }
  return totals;
}

// --- Validation ---

// Check saved loan data for a game state. Returns an empty list when valid, otherwise one
// message per problem. Also checks that CompanyState.debt equals the outstanding principal and
// that loan IDs stay below GameState.nextId.
export function validateLoans(state: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(state)) return ['Game state must be an object.'];
  const raw = state.loans;
  const company = state.company;
  const nextId = state.nextId;
  if (raw === undefined) {
    if (isRecord(company) && typeof company.debt === 'number' && company.debt !== 0) {
      errors.push(`Company debt ${company.debt} does not match outstanding loan balance 0.`);
    }
    return errors;
  }
  if (!Array.isArray(raw)) return ['Loans must be a list.'];

  const ids = new Set<number>();
  let debt = 0;
  raw.forEach((loan: unknown, index: number) => {
    const label = `Loan ${index}`;
    if (!isRecord(loan)) {
      errors.push(`${label} must be an object.`);
      return;
    }
    const id = loan.id;
    const principal = loan.principal;
    const balance = loan.balance;
    const dailyRate = loan.dailyRate;
    const takenDay = loan.takenDay;
    const lastInterestDay = loan.lastInterestDay;
    const interestPaid = loan.interestPaid;
    const principalRepaid = loan.principalRepaid;
    const closedDay = loan.closedDay;
    const status = loan.status;
    const day = state.day;
    // ECO-026: capitalized interest can raise the balance above the principal and
    // principalRepaid plus balance above the principal, but only after at least one interest
    // day was charged (lastInterestDay past takenDay). Before that, any excess is corruption.
    const accruedInterestDays =
      isWholeNumber(takenDay) &&
      takenDay >= 0 &&
      isWholeNumber(lastInterestDay) &&
      lastInterestDay > takenDay;

    if (!isPositiveInt(id)) {
      errors.push(`${label} needs a positive integer id.`);
    } else if (ids.has(id)) {
      errors.push(`${label} repeats id ${id}.`);
    } else {
      ids.add(id);
      if (isPositiveInt(nextId) && id >= nextId) {
        errors.push(`${label} id must be lower than nextId ${nextId}.`);
      }
    }
    if (!isPositiveInt(principal)) {
      errors.push(`${label} needs a positive whole-dollar principal.`);
    }
    if (!isWholeNumber(balance) || balance < 0) {
      errors.push(`${label} balance must be a whole number of dollars.`);
    } else if (isPositiveInt(principal) && balance > principal && !accruedInterestDays) {
      errors.push(`${label} balance cannot be higher than the principal.`);
    }
    if (typeof dailyRate !== 'number' || !Number.isFinite(dailyRate) || dailyRate < 0) {
      errors.push(`${label} dailyRate must be a non-negative finite number.`);
    }
    if (!isWholeNumber(takenDay) || takenDay < 0) {
      errors.push(`${label} takenDay must be a non-negative whole number.`);
    } else if (isWholeNumber(day) && day >= 0 && takenDay > day) {
      errors.push(`${label} takenDay cannot be later than the game day.`);
    }
    if (!isWholeNumber(lastInterestDay) || lastInterestDay < 0) {
      errors.push(`${label} lastInterestDay must be a non-negative whole number.`);
    } else {
      if (isWholeNumber(takenDay) && takenDay >= 0 && lastInterestDay < takenDay) {
        errors.push(`${label} lastInterestDay cannot be before takenDay.`);
      }
      if (isWholeNumber(day) && day >= 0 && lastInterestDay > day) {
        errors.push(`${label} lastInterestDay cannot be later than the game day.`);
      }
    }
    if (!isWholeNumber(interestPaid) || interestPaid < 0) {
      errors.push(`${label} interestPaid must be a non-negative whole number.`);
    }
    if (!isWholeNumber(principalRepaid) || principalRepaid < 0) {
      errors.push(`${label} principalRepaid must be a non-negative whole number.`);
    } else if (isPositiveInt(principal) && isWholeNumber(balance) && balance >= 0) {
      const covered = principalRepaid + balance;
      if (covered < principal) {
        errors.push(`${label} principalRepaid plus balance cannot be lower than the principal.`);
      } else if (covered > principal && !accruedInterestDays) {
        errors.push(`${label} principalRepaid plus balance must equal the principal.`);
      }
    }
    if (closedDay !== null && (!isWholeNumber(closedDay) || closedDay < 0)) {
      errors.push(`${label} closedDay must be a non-negative whole number or null.`);
    }
    if (status !== 'active' && status !== 'paid') {
      errors.push(`${label} status must be active or paid.`);
    } else if (status === 'active') {
      if (isWholeNumber(balance) && balance === 0) {
        errors.push(`${label} active loan needs a balance above zero.`);
      }
      if (closedDay !== null) errors.push(`${label} active loan cannot have a closedDay.`);
      if (isWholeNumber(balance) && balance >= 0) debt += balance;
    } else if (status === 'paid') {
      if (isWholeNumber(balance) && balance !== 0) {
        errors.push(`${label} paid loan needs a zero balance.`);
      }
      if (closedDay === null) {
        errors.push(`${label} paid loan needs a closedDay.`);
      } else if (isWholeNumber(closedDay)) {
        if (isWholeNumber(takenDay) && takenDay >= 0 && closedDay < takenDay) {
          errors.push(`${label} closedDay cannot be before takenDay.`);
        }
        if (isWholeNumber(day) && day >= 0 && closedDay > day) {
          errors.push(`${label} closedDay cannot be later than the game day.`);
        }
      }
    }
  });

  if (isRecord(company)) {
    const recordedDebt = company.debt;
    if (typeof recordedDebt !== 'number' || !Number.isFinite(recordedDebt) || recordedDebt < 0) {
      errors.push('Company debt must be a non-negative finite number.');
    } else if (recordedDebt !== debt) {
      errors.push(`Company debt ${recordedDebt} does not match outstanding loan balance ${debt}.`);
    }
  }
  return errors;
}
