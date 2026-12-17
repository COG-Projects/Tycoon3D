// Cargo acceptance, consumer demand limits and pay on delivery (CRG-012).
// Plain TypeScript, no Three.js. All state is plain JSON data.
//
// Each consumer industry type gets a ConsumerAccount built on the CRG-016 consumer
// demand state (stock cap, daily consumption) and the CRG-010 payment engine:
// - A consumer accepts only cargos that appear in one of its canonical consumer recipes.
//   Other cargos are rejected and pay nothing.
// - Daily demand comes from the catalog consumer recipes: batchesPerDay is the most
//   units the buyer takes per game day. Fixed-point daily demand is split into whole
//   units for the current day and a fractional remainder that carries to the next day.
//   So a 0.9 per day buyer takes 1 unit on the first day enough demand has built up and
//   exactly 9 units in 10 days. Unused whole demand does not pile up.
// - Accepted cargo enters the consumer stock up to CONSUMER_STOCK_CAP and is consumed
//   over time as ticks advance. Units over the daily demand or the stock cap are rejected.
// - A delivery is paid only for accepted units, using calculatePayment (distance, trip
//   time, cargo class, vehicle suitability and freshness) with whole dollar money.
//   Rejected units and rejected deliveries pay nothing.

import { CARGO_BY_ID } from '../../data/cargo/catalog';
import { getIndustry } from '../../data/industries/catalog';
import {
  CONSUMER_STOCK_CAP,
  DEMAND_PER_TICK_SCALE,
  consumerAcceptsCargo,
  consumerRecipesFor,
  createConsumerDemandState,
  deliverToConsumer,
  tickConsumerDemand,
  type CargoCounts,
  type ConsumerDemandState,
} from './consumerDemand';
import {
  calculatePayment,
  type PaymentInput,
  type PaymentResult,
  type PaymentVehicle,
} from './payments';
import { TICKS_PER_DAY } from './recipes';

/** Fixed-point scale for daily demand: 1,000,000 means one whole cargo unit per day. */
export const CONSUMER_DEMAND_SCALE = DEMAND_PER_TICK_SCALE;

/** One delivery trip's payment terms. Cargo and amount come from the delivery. */
export interface ConsumerDeliveryTrip {
  /** Tiles traveled across all legs since the cargo left its source. */
  distanceTiles: number;
  /** Whole ticks since the cargo left its source. */
  tripTicks: number;
  /** Cargo age in ticks for freshness. Default 0 (fresh). */
  ageTicks?: number;
  /** Delivering vehicle. Suitability is checked by the payment engine. */
  vehicle: PaymentVehicle;
}

/** Consumer acceptance, daily demand and payment state for one consumer industry type. */
export interface ConsumerAccount {
  industryId: string;
  /** Whole days elapsed since the account started. */
  day: number;
  /** Ticks into the current day, 0 .. TICKS_PER_DAY - 1. */
  tickInDay: number;
  /** Whole units the consumer will still take today, keyed by cargo id. */
  remainingToday: CargoCounts;
  /** Fractional demand carried to the next day, keyed by cargo id (scale: 1,000,000). */
  carry: CargoCounts;
  /** Whole units accepted on the current day, keyed by cargo id. */
  acceptedToday: CargoCounts;
  /** Whole units accepted in total, keyed by cargo id. */
  accepted: CargoCounts;
  /** Whole units rejected in total, keyed by cargo id. */
  rejected: CargoCounts;
  /** Whole dollars paid for accepted deliveries. */
  paid: number;
  /** Consumer stock, demand progress and consumption totals (CRG-016). */
  consumer: ConsumerDemandState;
}

export interface CreateConsumerAccountOptions {
  /** Whole cargo units on hand before the first tick. Checked against the stock cap. */
  stock?: CargoCounts;
}

/** Result of accepting one delivery at a consumer. */
export interface ConsumerDeliveryResult {
  industryId: string;
  cargoId: string;
  /** Units the caller offered. */
  requested: number;
  /** Units the consumer took into stock. */
  accepted: number;
  /** Units the consumer turned away. */
  rejected: number;
  /** Units rejected because this consumer does not take the cargo. */
  incompatible: number;
  /** Units rejected because today's demand allowance was used up. */
  overDemand: number;
  /** Units rejected because the consumer stock cap left no room. */
  overStock: number;
  /** Whole dollars paid for the accepted units. */
  payment: number;
  /** Full payment breakdown for the accepted units, or null when nothing was accepted. */
  paymentResult: PaymentResult | null;
}

/** Summary of advancing a consumer account by some ticks. */
export interface ConsumerAccountAdvance {
  industryId: string;
  ticks: number;
  /** Whole days that ended during this advance. */
  daysPassed: number;
  /** Whole units consumed from stock during this advance, keyed by cargo id. */
  consumed: CargoCounts;
  /** Ticks in which at least one consumer recipe paused on missing stock. */
  pausedTicks: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function addCounts(target: CargoCounts, source: CargoCounts): void {
  for (const [cargoId, amount] of Object.entries(source)) {
    target[cargoId] = (target[cargoId] ?? 0) + amount;
  }
}

/**
 * Daily demand of one consumer industry in fixed point (1,000,000 = one unit per day),
 * keyed by cargo id. Comes from the canonical catalog consumer recipes only.
 */
export function consumerDailyDemandFixed(industryId: string): CargoCounts {
  const demand: CargoCounts = {};
  for (const recipe of consumerRecipesFor(industryId)) {
    const perDay = Math.round(recipe.batchesPerDay * CONSUMER_DEMAND_SCALE);
    for (const io of recipe.inputs) {
      demand[io.cargoId] = (demand[io.cargoId] ?? 0) + io.amount * perDay;
    }
  }
  return demand;
}

/**
 * Roll the daily demand allowance: whole units for the new day are the carried
 * fractional demand plus today's catalog demand, and only the new fraction carries.
 */
function rollDailyAllowance(account: ConsumerAccount): void {
  const daily = consumerDailyDemandFixed(account.industryId);
  const remaining: CargoCounts = {};
  const carry: CargoCounts = {};
  for (const [cargoId, dailyFixed] of Object.entries(daily)) {
    const total = (account.carry[cargoId] ?? 0) + dailyFixed;
    const whole = Math.floor(total / CONSUMER_DEMAND_SCALE);
    const fraction = total - whole * CONSUMER_DEMAND_SCALE;
    if (whole > 0) remaining[cargoId] = whole;
    if (fraction > 0) carry[cargoId] = fraction;
  }
  account.remainingToday = remaining;
  account.carry = carry;
}

function assertAccount(account: ConsumerAccount): void {
  if (!isRecord(account)) throw new Error('Consumer account is missing.');
  if (typeof account.industryId !== 'string') {
    throw new Error('Consumer account needs an industry id.');
  }
  const industry = getIndustry(account.industryId);
  if (industry.kind !== 'consumer') {
    throw new Error(`Industry ${account.industryId} is not a consumer.`);
  }
  if (!isNonNegInt(account.day)) {
    throw new Error('Consumer account day must be a whole number that is zero or more.');
  }
  if (!isNonNegInt(account.tickInDay) || account.tickInDay >= TICKS_PER_DAY) {
    throw new Error(
      `Consumer account tickInDay must be a whole number from 0 to ${TICKS_PER_DAY - 1}.`,
    );
  }
  if (!isRecord(account.consumer) || account.consumer.industryId !== account.industryId) {
    throw new Error('Consumer account is missing its consumer demand state.');
  }
  for (const [label, map] of [
    ['remainingToday', account.remainingToday],
    ['carry', account.carry],
    ['acceptedToday', account.acceptedToday],
    ['accepted', account.accepted],
    ['rejected', account.rejected],
  ] as const) {
    if (!isRecord(map)) throw new Error(`Consumer account ${label} must be an object.`);
  }
  for (const [cargoId, value] of Object.entries(account.remainingToday)) {
    if (!isNonNegInt(value)) {
      throw new Error(
        `Consumer account remainingToday for ${cargoId} must be a whole number that is zero or more.`,
      );
    }
  }
  for (const [cargoId, value] of Object.entries(account.carry)) {
    if (!isNonNegInt(value) || value >= CONSUMER_DEMAND_SCALE) {
      throw new Error(
        `Consumer account carry for ${cargoId} must be fixed-point below one whole unit of demand.`,
      );
    }
  }
  for (const [label, map] of [
    ['acceptedToday', account.acceptedToday],
    ['accepted', account.accepted],
    ['rejected', account.rejected],
  ] as const) {
    for (const [cargoId, value] of Object.entries(map)) {
      if (!isNonNegInt(value)) {
        throw new Error(
          `Consumer account ${label} for ${cargoId} must be a whole number that is zero or more.`,
        );
      }
    }
  }
  if (!isNonNegInt(account.paid)) {
    throw new Error('Consumer account paid must be a whole dollar amount that is zero or more.');
  }
}

/**
 * Create the demand account for one consumer industry type.
 * The account starts on day 0 with the first day's whole-unit demand allowance and
 * the fractional demand carried into day 1. Non-consumers and bad stock are refused.
 */
export function createConsumerAccount(
  industryId: string,
  options: CreateConsumerAccountOptions = {},
): ConsumerAccount {
  if (typeof industryId !== 'string') throw new Error('Consumer industry id must be a string.');
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new Error('Consumer account options must be an object.');
  }
  const initialStock: CargoCounts = options.stock ?? {};
  const consumer = createConsumerDemandState(industryId, initialStock);
  const account: ConsumerAccount = {
    industryId,
    day: 0,
    tickInDay: 0,
    remainingToday: {},
    carry: {},
    acceptedToday: {},
    accepted: {},
    rejected: {},
    paid: 0,
    consumer,
  };
  rollDailyAllowance(account);
  return account;
}

/**
 * Accept one delivery at a consumer. Only compatible cargos are taken, and only up to
 * today's remaining demand allowance and the free room under CONSUMER_STOCK_CAP.
 * Accepted cargo enters the consumer stock and is paid with calculatePayment; rejected
 * units pay nothing. Bad amounts and bad trip data throw without changing state.
 */
export function acceptConsumerDelivery(
  account: ConsumerAccount,
  cargoId: string,
  amount: number,
  trip: ConsumerDeliveryTrip,
): ConsumerDeliveryResult {
  assertAccount(account);
  if (typeof cargoId !== 'string' || cargoId.length === 0) {
    throw new Error('Delivery cargo id must be a non-empty string.');
  }
  if (!isNonNegInt(amount)) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }

  const compatible =
    CARGO_BY_ID.has(cargoId) && consumerAcceptsCargo(account.industryId, cargoId);
  let accepted = 0;
  let incompatible = 0;
  let overDemand = 0;
  let overStock = 0;
  if (amount > 0) {
    if (!compatible) {
      incompatible = amount;
    } else {
      const demandLeft = Math.max(0, account.remainingToday[cargoId] ?? 0);
      const demandAllowed = Math.min(amount, demandLeft);
      overDemand = amount - demandAllowed;
      const stockRoom = Math.max(
        0,
        CONSUMER_STOCK_CAP - (account.consumer.stock[cargoId] ?? 0),
      );
      accepted = Math.min(demandAllowed, stockRoom);
      overStock = demandAllowed - accepted;
    }
  }
  const rejected = incompatible + overDemand + overStock;

  let paymentResult: PaymentResult | null = null;
  if (accepted > 0) {
    if (!isRecord(trip)) throw new Error('Consumer delivery trip is missing.');
    const input: PaymentInput = {
      cargoId,
      amount: accepted,
      distanceTiles: trip.distanceTiles,
      tripTicks: trip.tripTicks,
      vehicle: trip.vehicle,
    };
    if (trip.ageTicks !== undefined) input.ageTicks = trip.ageTicks;
    paymentResult = calculatePayment(input);
  }
  const payment = paymentResult ? paymentResult.payment : 0;

  if (accepted > 0) {
    const delivery = deliverToConsumer(account.consumer, cargoId, accepted);
    if (delivery.accepted !== accepted) {
      throw new Error('Consumer stock changed during delivery.');
    }
    const left = (account.remainingToday[cargoId] ?? 0) - accepted;
    if (left > 0) account.remainingToday[cargoId] = left;
    else delete account.remainingToday[cargoId];
    account.acceptedToday[cargoId] = (account.acceptedToday[cargoId] ?? 0) + accepted;
    account.accepted[cargoId] = (account.accepted[cargoId] ?? 0) + accepted;
    account.paid += payment;
  }
  if (rejected > 0) {
    account.rejected[cargoId] = (account.rejected[cargoId] ?? 0) + rejected;
  }

  return {
    industryId: account.industryId,
    cargoId,
    requested: amount,
    accepted,
    rejected,
    incompatible,
    overDemand,
    overStock,
    payment,
    paymentResult,
  };
}

/**
 * Advance a consumer account by a whole number of simulation ticks.
 * Each tick consumes stock at the catalog consumer rate (CRG-016). After TICKS_PER_DAY
 * ticks the day rolls over: acceptedToday clears and the next daily demand allowance is
 * set from today's catalog demand plus the fractional carry.
 */
export function advanceConsumerAccount(
  account: ConsumerAccount,
  ticks = 1,
): ConsumerAccountAdvance {
  assertAccount(account);
  if (!isNonNegInt(ticks)) {
    throw new Error('Consumer account ticks must be a whole number that is zero or more.');
  }
  const result: ConsumerAccountAdvance = {
    industryId: account.industryId,
    ticks,
    daysPassed: 0,
    consumed: {},
    pausedTicks: 0,
  };
  for (let tick = 0; tick < ticks; tick++) {
    const demandTick = tickConsumerDemand(account.consumer);
    addCounts(result.consumed, demandTick.consumed);
    if (demandTick.paused) result.pausedTicks++;
    account.tickInDay++;
    if (account.tickInDay >= TICKS_PER_DAY) {
      account.tickInDay = 0;
      account.day++;
      account.acceptedToday = {};
      rollDailyAllowance(account);
      result.daysPassed++;
    }
  }
  return result;
}

/** Advance a consumer account by whole game days (TICKS_PER_DAY ticks each). */
export function advanceConsumerAccountDays(
  account: ConsumerAccount,
  days = 1,
): ConsumerAccountAdvance {
  assertAccount(account);
  if (!isNonNegInt(days)) {
    throw new Error('Consumer account days must be a whole number that is zero or more.');
  }
  return advanceConsumerAccount(account, days * TICKS_PER_DAY);
}
