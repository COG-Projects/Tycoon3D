// AI company state and economy for the rivals lane. Plain TypeScript, no Three.js.
// All results are plain JSON data.
//
// An AI company holds cash, debt, vehicles, routes and a ledger. It uses the same
// economy rules as the player:
// - Vehicle purchase costs come from the shared vehicle registry and the same draft checks
//   as the player fleet (type, transport, locomotive and wagon limits).
// - Vehicle resale comes from the shared ECO-004 resale model.
// - Delivery payment comes from the shared cargo payment engine (CRG-010).
// - Daily running costs come from each unit type's runningCostPerDay, summed across the
//   locomotive and wagons, the same rule as fleet stats.
// - Every cash change goes through the ECO-001 ledger helpers with the same categories,
//   signs, notes, ids from nextId and validation. There are no rival-only multipliers or
//   grants.
//
// Routes and vehicles use the shared FleetState shapes and ID rules. Stops, depots and
// groups stay in the world/fleet state; a rival route has groupId null and its orders refer
// to stop IDs from the world.

import { SETTINGS } from '../../data/settings';
import type { VehicleType } from '../../data/vehicles/types';
import { calculatePayment, type PaymentResult } from '../cargo/payments';
import {
  LEDGER_NOTE_MAX,
  recordBuildExpense,
  recordDeliveryIncome,
  recordLoanBorrowed,
  recordLoanInterest,
  recordLoanRepayment,
  recordRunningCost,
  recordVehiclePurchase,
  recordVehicleSale,
  validateLedger,
} from '../economy/ledger';
import { getDailyInterest, LOAN_RULES } from '../economy/loans';
import { quoteVehicleResale } from '../economy/resale';
import { FLEET_VEHICLE_REGISTRY, nextVehicleName } from '../fleet/actions';
import { validateVehicleDraft } from '../fleet/drafts';
import { getRunningCostPerDay } from '../fleet/stats';
import { addVehicle, validateFleetState } from '../fleet/state';
import {
  isTransportKind,
  type FleetState,
  type Stop,
  type TransportKind,
  type VehicleState,
} from '../fleet/types';
import { isOrderLoadRule, type OrderLoadRule, type Route, type RouteOrder } from '../routes/types';
import type { GameState, LedgerEntry, TileCoord } from '../types';
import { createUnlockState, type VehicleRegistry } from '../unlocks/registry';

export const RIVAL_COMPANY_SAVE_VERSION = 1;

// One AI company. IDs for vehicles, units, routes, orders and ledger entries come from
// nextId and are never reused. Ledger entries use the same shape as the player ledger.
export interface RivalCompanyState {
  id: number;
  name: string;
  // Cash in dollars. Whole dollars for purchases, payments and loans; daily running costs
  // can add cents, the same as the player cash field.
  cash: number;
  // Outstanding loan principal in dollars, zero or more.
  debt: number;
  // Current game day for ledger entries. advanceRivalDay charges one day of running costs.
  day: number;
  // Shared ID counter for this company's vehicles, units, routes, orders and ledger.
  nextId: number;
  vehicles: VehicleState[];
  routes: Route[];
  ledger: LedgerEntry[];
}

export interface CreateRivalCompanyInput {
  id: number;
  name: string;
  // Default: SETTINGS.startingMoney, the same starting cash as the player.
  startingCash?: number;
  // Default: 0.
  startingDebt?: number;
  // Default: 0.
  day?: number;
  // Default: 1.
  nextId?: number;
}

export interface RivalEconomyOptions {
  // Vehicle type lookup. Default: FLEET_VEHICLE_REGISTRY (trucks and rail).
  registry?: VehicleRegistry;
}

interface RivalFailure {
  ok: false;
  error: string;
}

export interface RivalBuyVehicleRequest {
  transport: TransportKind;
  typeId: string;
  wagonTypeIds?: string[];
  name?: string;
  // Spawn tile. Default: { x: 0, y: 0 }.
  tile?: TileCoord;
  routeId?: number | null;
  note?: string;
}

export type RivalBuyVehicleResult =
  | { ok: true; vehicle: VehicleState; cost: number; ledgerEntry: LedgerEntry }
  | (RivalFailure & { cost?: number });

export interface RivalSellVehicleRequest {
  vehicleId: number;
  note?: string;
}

export type RivalSellVehicleResult =
  | { ok: true; vehicle: VehicleState; resale: number; ledgerEntry: LedgerEntry | null }
  | RivalFailure;

export interface RivalRouteOrderInput {
  stopId: number;
  tile: TileCoord;
  // Default: 'load'.
  load?: OrderLoadRule;
  // Default: 0. Must be at least 1 for 'wait' orders and 0 for other rules.
  waitTicks?: number;
  cargoId?: string | null;
}

export interface RivalRouteInput {
  name: string;
  transport: TransportKind;
  orders?: RivalRouteOrderInput[];
}

export type RivalRouteResult = { ok: true; route: Route } | RivalFailure;

export interface RivalDeliveryRequest {
  vehicleId: number;
  cargoId: string;
  amount: number;
  distanceTiles: number;
  tripTicks: number;
  ageTicks?: number;
  note?: string;
}

export type RivalDeliveryResult =
  | { ok: true; payment: number; result: PaymentResult; ledgerEntry: LedgerEntry | null }
  | RivalFailure;

export interface RivalBorrowRequest {
  amount: number;
  note?: string;
}

export type RivalBorrowResult =
  | { ok: true; loanId: number; ledgerEntry: LedgerEntry }
  | RivalFailure;

export interface RivalRepayRequest {
  amount: number;
  // Loan reference ID for the repayment entry. Default: a new id from nextId.
  loanId?: number;
  note?: string;
}

export type RivalRepayResult = { ok: true; ledgerEntry: LedgerEntry } | RivalFailure;

export type RivalDayResult =
  | {
      ok: true;
      day: number;
      // Daily running costs charged in this call, in dollars.
      totalCost: number;
      // Daily interest charged on the company debt in this call, in dollars.
      interestCost: number;
      entries: LedgerEntry[];
    }
  | RivalFailure;

export interface RivalBuildExpenseRequest {
  // Same build kinds as the player ledger: 'station' for a truck stop, 'infrastructure'
  // for rail stations, rail track, docks and airports.
  kind: 'station' | 'infrastructure';
  // Positive cost in dollars.
  amount: number;
  refId?: number | null;
  note?: string;
}

export interface RivalCompanySave {
  version: number;
  company: RivalCompanyState;
}

export interface RivalCompaniesSave {
  version: number;
  companies: RivalCompanyState[];
}

// --- Small validation helpers ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isPositiveInt(value: unknown): value is number {
  return isInt(value) && value >= 1;
}

function isNonNegativeInt(value: unknown): value is number {
  return isInt(value) && value >= 0;
}

function isTileCoord(value: unknown): value is TileCoord {
  return (
    isRecord(value) &&
    isNonNegativeInt(value.x) &&
    isNonNegativeInt(value.y)
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateNote(note: unknown): string | null {
  if (note === undefined) return null;
  if (typeof note !== 'string') return 'Ledger note must be a string.';
  if (note.length > LEDGER_NOTE_MAX) {
    return `Ledger note must be ${LEDGER_NOTE_MAX} characters or fewer.`;
  }
  return null;
}

function noteField(note: string | undefined): { note?: string } {
  return note === undefined ? {} : { note };
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// ECO-001 ledger helpers write to the cash field of a GameState-shaped object. This view
// forwards money, nextId, day and ledger to the rival company so the same helpers, checks
// and category rules apply without a second ledger implementation.
function ledgerView(company: RivalCompanyState): GameState {
  return {
    get day() {
      return company.day;
    },
    get nextId() {
      return company.nextId;
    },
    set nextId(value: number) {
      company.nextId = value;
    },
    get ledger() {
      return company.ledger;
    },
    get money() {
      return company.cash;
    },
    set money(value: number) {
      company.cash = value;
    },
  } as unknown as GameState;
}

function fleetView(company: RivalCompanyState): FleetState {
  return {
    vehicles: company.vehicles,
    routes: company.routes,
    groups: [],
    stops: [],
    depots: [],
    cargoLots: [],
    unlocks: createUnlockState(),
  };
}

// --- Create ---

export function createRivalCompany(input: CreateRivalCompanyInput): RivalCompanyState {
  if (!isRecord(input)) throw new Error('Rival company input must be an object.');
  if (!isPositiveInt(input.id)) throw new Error('Rival company id must be a positive integer.');
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    throw new Error('Rival company name must be a non-empty string.');
  }
  const startingCash = input.startingCash === undefined ? SETTINGS.startingMoney : input.startingCash;
  if (!isNonNegativeInt(startingCash)) {
    throw new Error('Rival starting cash must be a non-negative whole number.');
  }
  const startingDebt = input.startingDebt === undefined ? 0 : input.startingDebt;
  if (!isNonNegativeInt(startingDebt)) {
    throw new Error('Rival starting debt must be a non-negative whole number.');
  }
  const day = input.day === undefined ? 0 : input.day;
  if (!isNonNegativeInt(day)) {
    throw new Error('Rival company day must be a non-negative whole number.');
  }
  const nextId = input.nextId === undefined ? 1 : input.nextId;
  if (!isPositiveInt(nextId)) {
    throw new Error('Rival company nextId must be a positive integer.');
  }
  return {
    id: input.id,
    name: input.name.trim(),
    cash: startingCash,
    debt: startingDebt,
    day,
    nextId,
    vehicles: [],
    routes: [],
    ledger: [],
  };
}

// --- Vehicles ---

// Buy one vehicle for the company with the same checks and costs as the player fleet:
// shared draft validation (type, transport, locomotive, wagon rules and limits) and the
// shared purchase prices. The cost is taken from cash and recorded as a vehicle_purchase
// expense. Failed buys change nothing.
export function buyRivalVehicle(
  company: RivalCompanyState,
  request: RivalBuyVehicleRequest,
  options: RivalEconomyOptions = {},
): RivalBuyVehicleResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!isRecord(request)) return { ok: false, error: 'Vehicle request must be an object.' };
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };
  if (request.tile !== undefined && !isTileCoord(request.tile)) {
    return { ok: false, error: 'Vehicle tile must be a whole coordinate that is zero or more.' };
  }

  const rawTransport = request.transport;
  const rawRouteId = request.routeId === undefined ? null : request.routeId;
  const draft: Record<string, unknown> = {
    name: typeof request.name === 'string' ? request.name : '',
    transport: rawTransport,
    typeId: request.typeId,
    depotId: null,
    routeId: rawRouteId,
    groupId: null,
  };
  if (rawTransport === 'train') {
    draft.wagonTypeIds = request.wagonTypeIds === undefined ? [] : request.wagonTypeIds;
  } else if (request.wagonTypeIds !== undefined) {
    draft.wagonTypeIds = request.wagonTypeIds;
  }
  const draftCheck = validateVehicleDraft(draft, registry);
  if (!draftCheck.ok) return { ok: false, error: draftCheck.errors.join(' ') };

  // validateVehicleDraft confirmed transport, lead type and wagons when it passed.
  const transport = rawTransport as TransportKind;
  const leadType = registry.byId.get(request.typeId);
  if (!leadType) return { ok: false, error: `Unknown vehicle type: ${String(request.typeId)}.` };
  const wagonTypeIds: string[] =
    transport === 'train' && Array.isArray(request.wagonTypeIds)
      ? [...(request.wagonTypeIds as string[])]
      : [];

  const routeId: number | null = rawRouteId as number | null;
  if (routeId !== null) {
    if (!isPositiveInt(routeId)) return { ok: false, error: `Unknown route: ${String(routeId)}.` };
    const route = company.routes.find((r) => r.id === routeId) ?? null;
    if (!route) return { ok: false, error: `Unknown route: ${routeId}.` };
    if (route.transport !== transport) {
      return {
        ok: false,
        error: `Route ${routeId} is a ${route.transport} route, not a ${transport} route.`,
      };
    }
  }

  let cost = leadType.purchaseCost;
  for (const wagonTypeId of wagonTypeIds) {
    const wagonType = registry.byId.get(wagonTypeId);
    if (wagonType) cost += wagonType.purchaseCost;
  }

  const requestedName = request.name;
  const name =
    typeof requestedName === 'string' && requestedName.trim().length > 0
      ? requestedName
      : nextVehicleName(company.vehicles, leadType.name);

  if (!Number.isFinite(company.cash) || company.cash < cost) {
    return { ok: false, error: `Not enough money for a ${transport}.`, cost };
  }

  const tile: TileCoord =
    request.tile === undefined ? { x: 0, y: 0 } : { x: request.tile.x, y: request.tile.y };
  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  let vehicle: VehicleState;
  try {
    vehicle = addVehicle(
      fleetView(company),
      {
        name,
        transport,
        typeId: leadType.id,
        units: [{ typeId: leadType.id }, ...wagonTypeIds.map((typeId) => ({ typeId }))],
        routeId,
        groupId: null,
        tile,
      },
      () => company.nextId++,
    );
  } catch (error) {
    company.nextId = preNextId;
    return { ok: false, error: errorMessage(error) };
  }

  let ledgerEntry: LedgerEntry;
  try {
    ledgerEntry = recordVehiclePurchase(ledgerView(company), {
      amount: cost,
      refId: vehicle.id,
      ...noteField(request.note),
    });
  } catch (error) {
    company.vehicles.pop();
    company.nextId = preNextId;
    company.cash = preCash;
    company.ledger.length = preLedger;
    return { ok: false, error: errorMessage(error) };
  }
  return { ok: true, vehicle, cost, ledgerEntry };
}

// Sell a vehicle for its shared ECO-004 resale value. The resale is added to cash and
// recorded as a vehicle_sale income entry with the sold vehicle ID. Failed sales change
// nothing. Routes are not changed; a route stays for a replacement vehicle.
export function sellRivalVehicle(
  company: RivalCompanyState,
  request: RivalSellVehicleRequest,
  options: RivalEconomyOptions = {},
): RivalSellVehicleResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!isRecord(request)) return { ok: false, error: 'Vehicle sale request must be an object.' };
  if (!isPositiveInt(request.vehicleId)) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const index = company.vehicles.findIndex((v) => v.id === request.vehicleId);
  if (index === -1) return { ok: false, error: `Unknown vehicle: ${request.vehicleId}.` };
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };

  const vehicle = company.vehicles[index];
  const quote = quoteVehicleResale(vehicle, registry);
  if (!quote.ok) return { ok: false, error: quote.error };
  const resale = quote.resale;

  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  company.vehicles.splice(index, 1);

  let ledgerEntry: LedgerEntry | null = null;
  if (resale > 0) {
    try {
      ledgerEntry = recordVehicleSale(ledgerView(company), {
        amount: resale,
        refId: vehicle.id,
        ...noteField(request.note ?? `Sold ${vehicle.name}`),
      });
    } catch (error) {
      company.vehicles.splice(index, 0, vehicle);
      company.nextId = preNextId;
      company.cash = preCash;
      company.ledger.length = preLedger;
      return { ok: false, error: errorMessage(error) };
    }
  }
  return { ok: true, vehicle, resale, ledgerEntry };
}

// --- Routes ---

interface ParsedRouteOrder {
  stopId: number;
  tile: TileCoord;
  load: OrderLoadRule;
  waitTicks: number;
  cargoId: string | null;
}

function parseRouteOrder(
  raw: unknown,
): { ok: true; order: ParsedRouteOrder } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Order must be an object.' };
  if (!isPositiveInt(raw.stopId)) {
    return { ok: false, error: 'Order stopId must be a positive integer.' };
  }
  if (!isTileCoord(raw.tile)) {
    return { ok: false, error: 'Order tile must be a whole coordinate that is zero or more.' };
  }
  const load = raw.load === undefined ? 'load' : raw.load;
  if (!isOrderLoadRule(load)) {
    return { ok: false, error: `Unknown order load rule: ${String(raw.load)}.` };
  }
  const waitTicks = raw.waitTicks === undefined ? 0 : raw.waitTicks;
  if (!isNonNegativeInt(waitTicks)) {
    return { ok: false, error: 'Order waitTicks must be a non-negative whole number.' };
  }
  if (load === 'wait') {
    if (waitTicks < 1) return { ok: false, error: 'Wait orders need waitTicks of at least 1.' };
  } else if (waitTicks !== 0) {
    return {
      ok: false,
      error: 'Order waitTicks must be 0 unless the load rule is wait.',
    };
  }
  let cargoId: string | null = null;
  if (raw.cargoId !== undefined && raw.cargoId !== null) {
    if (typeof raw.cargoId !== 'string' || raw.cargoId.length === 0) {
      return { ok: false, error: 'Order cargoId must be a non-empty string or null.' };
    }
    cargoId = raw.cargoId;
  }
  return {
    ok: true,
    order: {
      stopId: raw.stopId,
      tile: { x: raw.tile.x, y: raw.tile.y },
      load,
      waitTicks,
      cargoId,
    },
  };
}

// Add a route for the company. Routes are free plans, the same as player route planning.
// Route and order IDs come from nextId. New orders start active with no ghost time.
// Failed routes change nothing.
export function addRivalRoute(company: RivalCompanyState, input: RivalRouteInput): RivalRouteResult {
  if (!isRecord(input)) return { ok: false, error: 'Route input must be an object.' };
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    return { ok: false, error: 'Route name must be a non-empty string.' };
  }
  if (!isTransportKind(input.transport)) {
    return { ok: false, error: `Unknown route transport: ${String(input.transport)}.` };
  }
  if (input.orders !== undefined && !Array.isArray(input.orders)) {
    return { ok: false, error: 'Route orders must be a list.' };
  }
  const rawOrders: unknown[] = input.orders === undefined ? [] : input.orders;
  const routeId = company.nextId;
  let nextOrderId = routeId + 1;
  const orders: RouteOrder[] = [];
  for (let index = 0; index < rawOrders.length; index++) {
    const parsed = parseRouteOrder(rawOrders[index]);
    if (!parsed.ok) {
      return { ok: false, error: `Route order ${index}: ${parsed.error}` };
    }
    orders.push({
      id: nextOrderId++,
      stopId: parsed.order.stopId,
      tile: parsed.order.tile,
      load: parsed.order.load,
      status: 'active',
      ghostTicks: 0,
      waitTicks: parsed.order.waitTicks,
      cargoId: parsed.order.cargoId,
    });
  }
  const route: Route = {
    id: routeId,
    name: input.name,
    transport: input.transport,
    orders,
    groupId: null,
  };
  company.nextId = nextOrderId;
  company.routes.push(route);
  return { ok: true, route };
}

// --- Deliveries ---

// Record a delivery for a company vehicle. Payment uses the shared CRG-010 payment engine
// for the cargo, distance, trip time, age and the vehicle's units. A positive payment is
// added to cash as a delivery income entry; spoiled cargo pays 0 and adds no ledger line.
// The vehicle's trips and income counters change the same way for every company.
export function recordRivalDelivery(
  company: RivalCompanyState,
  request: RivalDeliveryRequest,
  options: RivalEconomyOptions = {},
): RivalDeliveryResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  if (!isRecord(request)) return { ok: false, error: 'Delivery request must be an object.' };
  if (!isPositiveInt(request.vehicleId)) {
    return { ok: false, error: 'Vehicle ID must be a positive integer.' };
  }
  const vehicle = company.vehicles.find((v) => v.id === request.vehicleId);
  if (!vehicle) return { ok: false, error: `Unknown vehicle: ${request.vehicleId}.` };
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };

  const unitTypes: VehicleType[] = [];
  for (const unit of vehicle.units) {
    const type = registry.byId.get(unit.typeId);
    if (!type) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
    unitTypes.push(type);
  }

  let result: PaymentResult;
  try {
    result = calculatePayment({
      cargoId: request.cargoId,
      amount: request.amount,
      distanceTiles: request.distanceTiles,
      tripTicks: request.tripTicks,
      vehicle: { transport: vehicle.transport, unitTypes },
      ageTicks: request.ageTicks,
    });
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }

  let ledgerEntry: LedgerEntry | null = null;
  if (result.payment > 0) {
    try {
      ledgerEntry = recordDeliveryIncome(ledgerView(company), {
        amount: result.payment,
        refId: vehicle.id,
        ...noteField(request.note),
      });
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  }
  vehicle.trips += 1;
  vehicle.incomeTotal += result.payment;
  return { ok: true, payment: result.payment, result, ledgerEntry };
}

// --- Loans and debt ---

// Borrow whole dollars. Cash and debt both rise by the amount and a loan_received income
// entry is recorded with a new loan reference ID from nextId. No hidden grant: cash minus
// debt does not change. Failed requests change nothing.
export function borrowRivalLoan(
  company: RivalCompanyState,
  request: RivalBorrowRequest,
): RivalBorrowResult {
  if (!isRecord(request)) return { ok: false, error: 'Loan request must be an object.' };
  if (!isPositiveInt(request.amount)) {
    return { ok: false, error: 'Loan amount must be a positive whole number.' };
  }
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };

  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  const loanId = company.nextId++;
  let ledgerEntry: LedgerEntry;
  try {
    ledgerEntry = recordLoanBorrowed(ledgerView(company), {
      amount: request.amount,
      refId: loanId,
      ...noteField(request.note),
    });
  } catch (error) {
    company.nextId = preNextId;
    company.cash = preCash;
    company.ledger.length = preLedger;
    return { ok: false, error: errorMessage(error) };
  }
  company.debt += request.amount;
  return { ok: true, loanId, ledgerEntry };
}

// Repay part or all of the debt with cash. Cash and debt both fall by the amount and a
// loan_repayment expense entry is recorded. Rejects amounts over the debt and amounts over
// available cash. Failed requests change nothing.
export function repayRivalLoan(
  company: RivalCompanyState,
  request: RivalRepayRequest,
): RivalRepayResult {
  if (!isRecord(request)) return { ok: false, error: 'Loan request must be an object.' };
  if (!isPositiveInt(request.amount)) {
    return { ok: false, error: 'Repayment amount must be a positive whole number.' };
  }
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };
  if (request.amount > company.debt) {
    return { ok: false, error: 'Repayment is larger than the company debt.' };
  }
  if (!Number.isFinite(company.cash) || company.cash < request.amount) {
    return { ok: false, error: 'Not enough cash to repay the loan.' };
  }
  let loanRef: number;
  if (request.loanId !== undefined) {
    if (!isPositiveInt(request.loanId)) {
      return { ok: false, error: 'Loan ID must be a positive integer.' };
    }
    loanRef = request.loanId;
  } else {
    loanRef = company.nextId;
  }

  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  if (request.loanId === undefined) company.nextId++;
  let ledgerEntry: LedgerEntry;
  try {
    ledgerEntry = recordLoanRepayment(ledgerView(company), {
      amount: request.amount,
      refId: loanRef,
      ...noteField(request.note),
    });
  } catch (error) {
    company.nextId = preNextId;
    company.cash = preCash;
    company.ledger.length = preLedger;
    return { ok: false, error: errorMessage(error) };
  }
  company.debt -= request.amount;
  return { ok: true, ledgerEntry };
}

// Charge one infrastructure build cost to the company through the shared ledger. The cash
// falls by the amount and one station_build or infrastructure_build expense entry is
// recorded with an id from nextId. Failed requests change nothing.
export function recordRivalBuildExpense(
  company: RivalCompanyState,
  request: RivalBuildExpenseRequest,
): { ok: true; ledgerEntry: LedgerEntry } | RivalFailure {
  if (!isRecord(request)) return { ok: false, error: 'Build expense request must be an object.' };
  if (request.kind !== 'station' && request.kind !== 'infrastructure') {
    return { ok: false, error: `Unknown build kind: ${String(request.kind)}.` };
  }
  if (typeof request.amount !== 'number' || !Number.isFinite(request.amount) || request.amount <= 0) {
    return { ok: false, error: 'Build cost must be a positive number.' };
  }
  const noteError = validateNote(request.note);
  if (noteError) return { ok: false, error: noteError };
  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  let ledgerEntry: LedgerEntry;
  try {
    ledgerEntry = recordBuildExpense(ledgerView(company), {
      kind: request.kind,
      amount: request.amount,
      refId: request.refId,
      ...noteField(request.note),
    });
  } catch (error) {
    company.nextId = preNextId;
    company.cash = preCash;
    company.ledger.length = preLedger;
    return { ok: false, error: errorMessage(error) };
  }
  return { ok: true, ledgerEntry };
}

// --- Daily costs ---

// Advance the company by one day and charge one day of running costs for every vehicle.
// Each vehicle pays the sum of its units' runningCostPerDay, the same rule as fleet stats:
// the locomotive plus every wagon, or the single unit for trucks, planes and boats. Each
// vehicle gets one running_cost expense entry on the new day. This matches the player rule
// that charges daily running costs at day rollover; costs can take cash below zero.
// A company with debt also pays one day of interest on the whole debt with the same rule as
// player loans: getDailyInterest(debt, LOAN_RULES.dailyInterestRate), recorded as one
// loan_interest expense entry. The entry uses the company id as refId because rival debt is
// one aggregate balance, not a list of loans.
export function advanceRivalDay(
  company: RivalCompanyState,
  options: RivalEconomyOptions = {},
): RivalDayResult {
  const registry = options.registry ?? FLEET_VEHICLE_REGISTRY;
  const plans: { vehicle: VehicleState; cost: number }[] = [];
  for (const vehicle of company.vehicles) {
    let cost = 0;
    for (const unit of vehicle.units) {
      const type = registry.byId.get(unit.typeId);
      if (!type) return { ok: false, error: `Unknown vehicle type: ${unit.typeId}.` };
      cost += getRunningCostPerDay(type);
    }
    if (Number.isFinite(cost) && cost > 0) plans.push({ vehicle, cost });
  }

  const preDay = company.day;
  const preNextId = company.nextId;
  const preCash = company.cash;
  const preLedger = company.ledger.length;
  const preRunning = plans.map((plan) => plan.vehicle.runningCostTotal);
  company.day += 1;
  const entries: LedgerEntry[] = [];
  let totalCost = 0;
  let interestCost = 0;
  try {
    for (const plan of plans) {
      const entry = recordRunningCost(ledgerView(company), {
        amount: plan.cost,
        refId: plan.vehicle.id,
      });
      plan.vehicle.runningCostTotal += plan.cost;
      entries.push(entry);
      totalCost += plan.cost;
    }
    if (typeof company.debt === 'number' && Number.isFinite(company.debt) && company.debt > 0) {
      const interest = getDailyInterest(company.debt, LOAN_RULES.dailyInterestRate);
      if (interest > 0) {
        const entry = recordLoanInterest(ledgerView(company), {
          amount: interest,
          refId: company.id,
          note: 'Daily loan interest',
        });
        entries.push(entry);
        interestCost = interest;
      }
    }
  } catch (error) {
    company.day = preDay;
    company.nextId = preNextId;
    company.cash = preCash;
    company.ledger.length = preLedger;
    plans.forEach((plan, index) => {
      plan.vehicle.runningCostTotal = preRunning[index];
    });
    return { ok: false, error: errorMessage(error) };
  }
  return {
    ok: true,
    day: company.day,
    totalCost: Math.round(totalCost * 100) / 100,
    interestCost,
    entries,
  };
}

// --- Validation and saves ---

// Check the vehicle and route lists with the shared FleetState validator. Rival routes refer
// to world stop IDs, so temporary stops with remapped IDs are made only for validation; the
// company itself does not own stops or groups.
function isValidRivalFleet(vehicles: unknown[], routes: unknown[]): boolean {
  const usedIds = new Set<number>();
  const collect = (value: unknown): void => {
    if (isPositiveInt(value)) usedIds.add(value);
  };
  for (const rawVehicle of vehicles) {
    if (!isRecord(rawVehicle)) continue;
    collect(rawVehicle.id);
    if (Array.isArray(rawVehicle.units)) {
      for (const unit of rawVehicle.units) {
        if (isRecord(unit)) collect(unit.id);
      }
    }
  }
  for (const rawRoute of routes) {
    if (!isRecord(rawRoute)) continue;
    collect(rawRoute.id);
    if (Array.isArray(rawRoute.orders)) {
      for (const order of rawRoute.orders) {
        if (isRecord(order)) collect(order.id);
      }
    }
  }
  let nextSynthetic = 1;
  for (const id of usedIds) if (id >= nextSynthetic) nextSynthetic = id + 1;

  const stopIdMap = new Map<number, number>();
  const stops: Stop[] = [];
  const remappedRoutes: unknown[] = [];
  for (const rawRoute of routes) {
    if (!isRecord(rawRoute)) {
      remappedRoutes.push(rawRoute);
      continue;
    }
    const rawOrders = rawRoute.orders;
    if (!Array.isArray(rawOrders)) {
      remappedRoutes.push(rawRoute);
      continue;
    }
    const remappedOrders: unknown[] = [];
    for (const rawOrder of rawOrders) {
      if (!isRecord(rawOrder)) {
        remappedOrders.push(rawOrder);
        continue;
      }
      const stopId = rawOrder.stopId;
      if (!isPositiveInt(stopId)) {
        remappedOrders.push(rawOrder);
        continue;
      }
      let synthetic = stopIdMap.get(stopId);
      if (synthetic === undefined) {
        synthetic = nextSynthetic++;
        stopIdMap.set(stopId, synthetic);
        const rawTile = rawOrder.tile;
        const tile: TileCoord = isTileCoord(rawTile)
          ? { x: rawTile.x, y: rawTile.y }
          : { x: 0, y: 0 };
        stops.push({
          id: synthetic,
          kind: 'truck_stop',
          name: 'Stop',
          tile,
          orientation: 0,
          tiles: [{ x: tile.x, y: tile.y }],
          bays: 1,
          industryId: null,
        });
      }
      remappedOrders.push({ ...rawOrder, stopId: synthetic });
    }
    remappedRoutes.push({ ...rawRoute, orders: remappedOrders });
  }

  const candidate = {
    vehicles,
    routes: remappedRoutes,
    groups: [],
    stops,
    depots: [],
    cargoLots: [],
    unlocks: createUnlockState(),
  };
  return validateFleetState(candidate) !== null;
}

// Validate a complete rival company state. Returns an empty list when valid, otherwise one
// message per problem. Checks the same fleet shape rules as the v8 save, the ECO-001 ledger
// rules, unique IDs and nextId above every ID.
export function validateRivalCompany(raw: unknown): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Rival company must be an object.'];
  if (!isPositiveInt(raw.id)) errors.push('Rival company id must be a positive integer.');
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0) {
    errors.push('Rival company name must be a non-empty string.');
  }
  if (typeof raw.cash !== 'number' || !Number.isFinite(raw.cash)) {
    errors.push('Rival company cash must be a finite number.');
  }
  if (typeof raw.debt !== 'number' || !Number.isFinite(raw.debt) || raw.debt < 0) {
    errors.push('Rival company debt must be a finite number that is zero or more.');
  }
  if (!isNonNegativeInt(raw.day)) {
    errors.push('Rival company day must be a non-negative whole number.');
  }
  if (!isPositiveInt(raw.nextId)) {
    errors.push('Rival company nextId must be a positive integer.');
  }

  const vehicles = raw.vehicles;
  const routes = raw.routes;
  const ledger = raw.ledger;
  if (!Array.isArray(vehicles)) errors.push('Rival company vehicles must be a list.');
  if (!Array.isArray(routes)) errors.push('Rival company routes must be a list.');
  if (!Array.isArray(ledger)) errors.push('Rival company ledger must be a list.');
  if (Array.isArray(ledger)) {
    errors.push(...validateLedger(ledger, isPositiveInt(raw.nextId) ? raw.nextId : undefined));
  }

  if (Array.isArray(vehicles) && Array.isArray(routes)) {
    if (!isValidRivalFleet(vehicles, routes)) {
      errors.push('Rival company vehicles and routes must be a valid fleet state.');
    }
    const ids = new Set<number>();
    let maxId = 0;
    let idProblem = false;
    const claim = (id: unknown): void => {
      if (!isPositiveInt(id) || ids.has(id)) {
        idProblem = true;
        return;
      }
      ids.add(id);
      if (id > maxId) maxId = id;
    };
    for (const rawVehicle of vehicles) {
      if (!isRecord(rawVehicle)) continue;
      claim(rawVehicle.id);
      if (Array.isArray(rawVehicle.units)) {
        for (const unit of rawVehicle.units) if (isRecord(unit)) claim(unit.id);
      }
    }
    for (const rawRoute of routes) {
      if (!isRecord(rawRoute)) continue;
      claim(rawRoute.id);
      if (Array.isArray(rawRoute.orders)) {
        for (const order of rawRoute.orders) if (isRecord(order)) claim(order.id);
      }
    }
    if (Array.isArray(ledger)) {
      for (const entry of ledger) if (isRecord(entry)) claim(entry.id);
    }
    if (idProblem) {
      errors.push('Rival company fleet and ledger IDs must be unique positive integers.');
    } else if (isPositiveInt(raw.nextId) && maxId >= raw.nextId) {
      errors.push(`Rival company nextId ${raw.nextId} must be greater than the highest id ${maxId}.`);
    }
  }
  return errors;
}

// Save one rival company as a versioned plain JSON object with a deep copy of its state.
export function saveRivalCompany(company: RivalCompanyState): RivalCompanySave {
  const errors = validateRivalCompany(company);
  if (errors.length > 0) throw new Error(`Cannot save rival company: ${errors.join(' ')}`);
  return { version: RIVAL_COMPANY_SAVE_VERSION, company: clonePlain(company) };
}

// Load one rival company from a versioned save object. Throws on a wrong version or invalid
// state. Returns a fresh deep copy that shares nothing with the input.
export function loadRivalCompany(raw: unknown): RivalCompanyState {
  if (!isRecord(raw)) throw new Error('Rival company save must be an object.');
  if (raw.version !== RIVAL_COMPANY_SAVE_VERSION) {
    throw new Error(`Unsupported rival company save version: ${String(raw.version)}.`);
  }
  const errors = validateRivalCompany(raw.company);
  if (errors.length > 0) throw new Error(`Invalid rival company save: ${errors.join(' ')}`);
  return clonePlain(raw.company as RivalCompanyState);
}

// Save a list of rival companies with unique company IDs.
export function saveRivalCompanies(companies: readonly RivalCompanyState[]): RivalCompaniesSave {
  if (!Array.isArray(companies)) throw new Error('Rival companies must be a list.');
  const ids = new Set<number>();
  for (const company of companies) {
    const errors = validateRivalCompany(company);
    if (errors.length > 0) throw new Error(`Cannot save rival company: ${errors.join(' ')}`);
    if (ids.has(company.id)) throw new Error(`Duplicate rival company id ${company.id}.`);
    ids.add(company.id);
  }
  return {
    version: RIVAL_COMPANY_SAVE_VERSION,
    companies: clonePlain(companies) as RivalCompanyState[],
  };
}

// Load a list of rival companies from a versioned save object. Throws on a wrong version,
// invalid company state or duplicate company IDs.
export function loadRivalCompanies(raw: unknown): RivalCompanyState[] {
  if (!isRecord(raw)) throw new Error('Rival companies save must be an object.');
  if (raw.version !== RIVAL_COMPANY_SAVE_VERSION) {
    throw new Error(`Unsupported rival companies save version: ${String(raw.version)}.`);
  }
  if (!Array.isArray(raw.companies)) {
    throw new Error('Rival companies save needs a companies list.');
  }
  const ids = new Set<number>();
  const loaded: RivalCompanyState[] = [];
  raw.companies.forEach((item: unknown, index: number) => {
    const errors = validateRivalCompany(item);
    if (errors.length > 0) {
      throw new Error(`Invalid rival company ${index}: ${errors.join(' ')}`);
    }
    const company = item as RivalCompanyState;
    if (ids.has(company.id)) throw new Error(`Duplicate rival company id ${company.id}.`);
    ids.add(company.id);
    loaded.push(clonePlain(company));
  });
  return loaded;
}
