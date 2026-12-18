// Mail cargo and town mail demand simulation (TWN-004). Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// Mail and parcels come from the post office (CRG-011 production world). The post office
// produces both at its catalog rate, the sorting hub consumes them at its catalog rate, and
// towns accept both as mail demand with growth points (TWN-001/TWN-003). Delivery payment
// uses the shared CRG-010 payment engine with the TWN-003 town demand factor.
//
// This module composes the existing engines instead of adding a second cargo or recipe list:
// - data: src/data/cargo/mail.ts (cargos, producers, consumers, stops, town mail rates);
// - production: createMailProductionWorld / advanceMailProduction / collectMailFromPostOffice;
// - stops: getMailStop / mailStopsForIndustry / mailStopAccepts;
// - town delivery: deliverMailToTown (demand stock + TWN-001 growth + optional payment);
// - payment: calculateMailTownPayment (CRG-010 payment + TWN-003 town demand factor).

import {
  MAIL_CONSUMER_INDUSTRY_IDS,
  MAIL_PRODUCER_INDUSTRY_IDS,
  MAIL_STOPS,
  MAIL_TOWN_DEMAND,
  getMailStopDef,
  isMailCargoId,
  type MailCargoId,
  type MailStopDef,
  type MailStopRole,
} from '../../data/cargo/mail';
import { getCargo } from '../../data/cargo/catalog';
import {
  advanceProduction,
  advanceProductionDays,
  createProductionWorld,
  deliverCargoToIndustry,
  productionStock,
  takeIndustryStock,
  type IndustryDelivery,
  type ProductionTickResult,
  type ProductionWorld,
  type StockWithdrawal,
} from '../cargo/production';
import type { PaymentInput, PaymentVehicle } from '../cargo/payments';
import {
  calculateTownDeliveryPayment,
  deliverToTownDemand,
  type TownPaymentResult,
} from './demand';
import type { TownDeliveryResult } from './growth';
import type { GameState } from '../types';

const MAIL_PRODUCER_ID = MAIL_PRODUCER_INDUSTRY_IDS[0];
const MAIL_CONSUMER_ID = MAIL_CONSUMER_INDUSTRY_IDS[0];

/** Optional CRG-010 payment fields for a mail delivery to a town. */
export interface MailTownPaymentOptions {
  distanceTiles: number;
  tripTicks: number;
  vehicle: PaymentVehicle;
  ageTicks?: number;
}

/** Result of a mail delivery to a town stop. */
export interface MailTownDeliveryResult {
  townId: number;
  cargoId: MailCargoId;
  category: 'mail';
  amount: number;
  /** Mail category stock after delivery. */
  stock: number;
  /** Mail category units delivered so far. */
  delivered: number;
  /** Growth points per building used by TWN-001 growth. */
  growthThreshold: number;
  growth: TownDeliveryResult;
  /** CRG-010 payment with the town demand factor, or null when no payment options are passed. */
  payment: TownPaymentResult | null;
}

function assertMailCargo(cargoId: string): MailCargoId {
  // getCargo throws "Unknown cargo type" for cargo ids outside the catalog.
  getCargo(cargoId);
  if (!isMailCargoId(cargoId)) {
    throw new Error(`Cargo ${cargoId} is not a mail cargo.`);
  }
  return cargoId;
}

/** Daily town mail demand for one town kind. */
export function mailTownDailyDemand(kind: keyof typeof MAIL_TOWN_DEMAND.dailyRates): number {
  const rate = MAIL_TOWN_DEMAND.dailyRates[kind];
  if (rate === undefined) throw new Error(`Unknown town kind: ${String(kind)}`);
  return rate;
}

// --- Production and stops ---

/**
 * Create a mail production world with the post office producer and sorting hub consumer.
 * The optional seed starts the recipes at seeded progress through the shared FND-005 RNG.
 */
export function createMailProductionWorld(seed?: number): ProductionWorld {
  if (seed !== undefined && (typeof seed !== 'number' || !Number.isFinite(seed))) {
    throw new Error('Mail production seed must be a finite number.');
  }
  const options = seed === undefined ? {} : { seed };
  return createProductionWorld(
    [{ typeId: MAIL_PRODUCER_ID }, { typeId: MAIL_CONSUMER_ID }],
    options,
  );
}

/** Advance a mail production world by whole ticks (post office and sorting hub both run). */
export function advanceMailProduction(
  world: ProductionWorld,
  ticks = 1,
): ProductionTickResult {
  return advanceProduction(world, ticks);
}

/** Advance a mail production world by whole game days. */
export function advanceMailProductionDays(
  world: ProductionWorld,
  days = 1,
): ProductionTickResult {
  return advanceProductionDays(world, days);
}

/** Whole units of mail or parcels waiting at the post office. */
export function mailStockAtPostOffice(world: ProductionWorld, cargoId: string): number {
  const mailCargoId = assertMailCargo(cargoId);
  return productionStock(world, MAIL_PRODUCER_ID, mailCargoId);
}

/** Take mail or parcels from the post office pickup, up to the stock on hand. */
export function collectMailFromPostOffice(
  world: ProductionWorld,
  cargoId: string,
  amount: number,
): StockWithdrawal {
  const mailCargoId = assertMailCargo(cargoId);
  return takeIndustryStock(world, MAIL_PRODUCER_ID, mailCargoId, amount);
}

/** Unload mail or parcels at the sorting hub dropoff. */
export function deliverMailToSortingHub(
  world: ProductionWorld,
  cargoId: string,
  amount: number,
): IndustryDelivery {
  const mailCargoId = assertMailCargo(cargoId);
  return deliverCargoToIndustry(world, MAIL_CONSUMER_ID, mailCargoId, amount);
}

/** Look up one mail stop definition by id. Throws for unknown stop ids. */
export function getMailStop(id: string): MailStopDef {
  return getMailStopDef(id);
}

/** Mail stops owned by an industry, for example the post office pickup. */
export function mailStopsForIndustry(industryId: string): MailStopDef[] {
  return MAIL_STOPS.filter((stop) => stop.ownerIndustryIds.includes(industryId));
}

/** Mail stops with one role, in data order. */
export function mailStopsForRole(role: MailStopRole): MailStopDef[] {
  return MAIL_STOPS.filter((stop) => stop.role === role);
}

/** True when a mail stop accepts the cargo. False for non-mail cargo and unknown cargo. */
export function mailStopAccepts(stopId: string, cargoId: string): boolean {
  const stop = getMailStopDef(stopId);
  if (!isMailCargoId(cargoId)) return false;
  return stop.cargoIds.includes(cargoId);
}

// --- Town mail delivery and payment ---

/**
 * CRG-010 payment for a mail or parcels delivery to a town, with the town demand factor.
 * The cargo must be mail or parcels; bad cargo, vehicle or distance input throws.
 */
export function calculateMailTownPayment(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
  options: MailTownPaymentOptions,
): TownPaymentResult {
  const mailCargoId = assertMailCargo(cargoId);
  if (!options || typeof options !== 'object') {
    throw new Error('Mail payment options are missing.');
  }
  const input: PaymentInput = {
    cargoId: mailCargoId,
    amount,
    distanceTiles: options.distanceTiles,
    tripTicks: options.tripTicks,
    vehicle: options.vehicle,
  };
  if (options.ageTicks !== undefined) input.ageTicks = options.ageTicks;
  return calculateTownDeliveryPayment(state, townId, input);
}

/**
 * Deliver mail or parcels to a town. The cargo enters TWN-003 town demand stock and earns
 * TWN-001 growth points for the mail category. With payment options, the return value also
 * carries the CRG-010 payment adjusted by town demand.
 */
export function deliverMailToTown(
  state: GameState,
  townId: number,
  cargoId: string,
  amount: number,
  paymentOptions?: MailTownPaymentOptions,
): MailTownDeliveryResult {
  const mailCargoId = assertMailCargo(cargoId);
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('Delivery amount must be a whole number that is zero or more.');
  }
  const delivery = deliverToTownDemand(state, townId, mailCargoId, amount);
  const payment =
    paymentOptions && amount > 0
      ? calculateMailTownPayment(state, townId, mailCargoId, amount, paymentOptions)
      : null;
  return {
    townId: delivery.townId,
    cargoId: mailCargoId,
    category: 'mail',
    amount,
    stock: delivery.stock,
    delivered: delivery.delivered,
    growthThreshold: delivery.growthThreshold,
    growth: delivery.growth,
    payment,
  };
}
