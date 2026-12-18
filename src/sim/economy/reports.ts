import { TRANSPORT_KINDS, type CargoLot, type TransportKind, type VehicleState } from '../fleet/types';
import type { Route } from '../routes/types';
import type { GameState, LedgerEntry } from '../types';
import { isExpenseCategory, isIncomeCategory, type LedgerCategory } from './ledger';

// ECO-005 reports and graph data. Plain TypeScript, no Three.js and no DOM/UI coupling.
// Reports aggregate the ledger (ECO-001) and current fleet/cargo snapshots into day rows.
//
// Day row fields:
// - income, expenses and profit from the ledger entries of that day. Expenses are shown as a
//   positive cost; profit is income minus expenses. Category maps split both sides.
// - cash is the cash balance at the end of the day. It starts from opening cash (derived from
//   current cash minus ledger entries on or after fromDay, or given explicitly) and adds each
//   day's net profit. With every entry included the final cash equals the current cash.
// - fleet shows end-of-day vehicle count (reconstructed from current vehicles and later
//   vehicle purchase/sale ledger entries), purchase count/spend, sale count/income and running
//   cost.
// - cargo shows delivery count and delivery income from the ledger, plus cargo units per cargo
//   id from optional cargoDeliveries records.
//
// Empty periods produce zero rows (with constant cash) and graph arrays of zeros.

export interface CargoDelivery {
  day: number;
  cargoId: string;
  units: number;
  // Optional revenue for this cargo record. Ledger delivery income is reported separately.
  income?: number;
}

export interface ReportSource {
  ledger: readonly LedgerEntry[];
  money?: number;
  company?: { cash?: number };
  vehicles?: readonly VehicleState[];
  routes?: readonly Route[];
  cargoLots?: readonly CargoLot[];
  cargoDeliveries?: readonly CargoDelivery[];
  currentDay?: number;
}

export interface ReportOptions {
  fromDay?: number;
  toDay?: number;
  // Cash balance before the first day of the report. Default: derived from current cash and
  // ledger entries on or after fromDay.
  openingCash?: number;
  currentDay?: number;
  // Include days with no activity. Default true.
  includeEmptyDays?: boolean;
  cargoLots?: readonly CargoLot[];
  cargoDeliveries?: readonly CargoDelivery[];
}

export interface DailyFleetReport {
  // Vehicles owned at the end of this day.
  vehicleCount: number;
  vehiclePurchases: number;
  purchaseSpend: number;
  vehicleSales: number;
  saleIncome: number;
  runningCost: number;
  maintenance: number;
  service: number;
}

export interface DailyCargoReport {
  // Number of ledger delivery entries on this day.
  deliveries: number;
  // Ledger delivery income on this day.
  deliveryIncome: number;
  // Units from cargoDeliveries records on this day.
  deliveredUnits: number;
  deliveredByCargo: Record<string, number>;
  deliveryRecords: number;
}

export interface DailyReport {
  day: number;
  income: number;
  expenses: number;
  profit: number;
  cash: number;
  ledgerEntryCount: number;
  incomeByCategory: Record<string, number>;
  expensesByCategory: Record<string, number>;
  fleet: DailyFleetReport;
  cargo: DailyCargoReport;
}

export interface FleetSnapshot {
  vehicleCount: number;
  unitCount: number;
  byTransport: Record<TransportKind, number>;
  cargoUnitsOnBoard: number;
  cargoOnBoard: Record<string, number>;
}

export interface CargoSnapshot {
  lotCount: number;
  units: number;
  byCargo: Record<string, number>;
}

export interface CompanyReports {
  fromDay: number;
  toDay: number;
  openingCash: number;
  closingCash: number;
  days: DailyReport[];
  totals: {
    income: number;
    expenses: number;
    profit: number;
    ledgerEntryCount: number;
    vehiclePurchases: number;
    purchaseSpend: number;
    vehicleSales: number;
    saleIncome: number;
    deliveredUnits: number;
    deliveries: number;
    deliveryIncome: number;
  };
  incomeByCategory: Record<string, number>;
  expensesByCategory: Record<string, number>;
  fleetSnapshot: FleetSnapshot;
  cargoSnapshot: CargoSnapshot;
}

export interface ReportGraphSeries {
  days: number[];
  income: number[];
  expenses: number[];
  profit: number[];
  cash: number[];
  fleetVehicles: number[];
  vehiclePurchases: number[];
  purchaseSpend: number[];
  vehicleSales: number[];
  saleIncome: number[];
  runningCost: number[];
  cargoDeliveredUnits: number[];
  cargoDeliveryIncome: number[];
  incomeByCategory: Record<string, number[]>;
  expensesByCategory: Record<string, number[]>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function roundCents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function addToMap(map: Record<string, number>, key: string, value: number): void {
  map[key] = roundCents((map[key] ?? 0) + value);
}

function emptyTransportCounts(): Record<TransportKind, number> {
  const counts = {} as Record<TransportKind, number>;
  for (const kind of TRANSPORT_KINDS) counts[kind] = 0;
  return counts;
}

function emptyFleetSnapshot(): FleetSnapshot {
  return {
    vehicleCount: 0,
    unitCount: 0,
    byTransport: emptyTransportCounts(),
    cargoUnitsOnBoard: 0,
    cargoOnBoard: {},
  };
}

function emptyCargoSnapshot(): CargoSnapshot {
  return { lotCount: 0, units: 0, byCargo: {} };
}

// --- Input validation ---

function validateSource(source: unknown): string[] {
  if (!isRecord(source)) return ['Report source must be an object.'];
  const errors: string[] = [];
  if (!Array.isArray(source.ledger)) errors.push('Report source ledger must be a list.');
  else {
    source.ledger.forEach((entry: unknown, index: number) => {
      if (!isRecord(entry)) {
        errors.push(`Ledger entry ${index} must be an object.`);
        return;
      }
      if (!isNonNegativeInt(entry.day)) errors.push(`Ledger entry ${index} day must be a non-negative integer.`);
      if (typeof entry.category !== 'string' || entry.category.length === 0) {
        errors.push(`Ledger entry ${index} category must be a non-empty string.`);
      }
      if (typeof entry.amount !== 'number' || !Number.isFinite(entry.amount)) {
        errors.push(`Ledger entry ${index} amount must be a finite number.`);
      }
    });
  }
  if (source.vehicles !== undefined && !Array.isArray(source.vehicles)) {
    errors.push('Report source vehicles must be a list.');
  }
  if (source.cargoLots !== undefined && !Array.isArray(source.cargoLots)) {
    errors.push('Report source cargoLots must be a list.');
  }
  if (source.cargoDeliveries !== undefined) {
    if (!Array.isArray(source.cargoDeliveries)) {
      errors.push('Report source cargoDeliveries must be a list.');
    } else {
      source.cargoDeliveries.forEach((record: unknown, index: number) => {
        if (!isRecord(record)) {
          errors.push(`Cargo delivery ${index} must be an object.`);
          return;
        }
        if (!isNonNegativeInt(record.day)) errors.push(`Cargo delivery ${index} day must be a non-negative integer.`);
        if (typeof record.cargoId !== 'string' || record.cargoId.length === 0) {
          errors.push(`Cargo delivery ${index} cargoId must be a non-empty string.`);
        }
        if (!isNonNegativeInt(record.units)) errors.push(`Cargo delivery ${index} units must be a non-negative integer.`);
        if (
          record.income !== undefined &&
          (typeof record.income !== 'number' || !Number.isFinite(record.income))
        ) {
          errors.push(`Cargo delivery ${index} income must be a finite number.`);
        }
      });
    }
  }
  return errors;
}

function validateOptions(options: unknown): string[] {
  if (!isRecord(options)) return ['Report options must be an object.'];
  const errors: string[] = [];
  if (options.fromDay !== undefined && !isNonNegativeInt(options.fromDay)) {
    errors.push('Report fromDay must be a non-negative integer.');
  }
  if (options.toDay !== undefined && !isNonNegativeInt(options.toDay)) {
    errors.push('Report toDay must be a non-negative integer.');
  }
  const fromDay = isNonNegativeInt(options.fromDay) ? options.fromDay : null;
  const toDay = isNonNegativeInt(options.toDay) ? options.toDay : null;
  if (fromDay !== null && toDay !== null && fromDay > toDay) {
    errors.push('Report fromDay must not be after toDay.');
  }
  if (
    options.openingCash !== undefined &&
    (typeof options.openingCash !== 'number' || !Number.isFinite(options.openingCash))
  ) {
    errors.push('Report openingCash must be a finite number.');
  }
  if (options.currentDay !== undefined && !isNonNegativeInt(options.currentDay)) {
    errors.push('Report currentDay must be a non-negative integer.');
  }
  return errors;
}

// --- Snapshots ---

function fleetSnapshot(vehicles: readonly VehicleState[] | undefined): FleetSnapshot {
  if (!vehicles || vehicles.length === 0) return emptyFleetSnapshot();
  const snapshot = emptyFleetSnapshot();
  for (const vehicle of vehicles) {
    snapshot.vehicleCount++;
    if ((TRANSPORT_KINDS as readonly string[]).includes(vehicle.transport)) {
      snapshot.byTransport[vehicle.transport]++;
    }
    for (const unit of vehicle.units ?? []) {
      snapshot.unitCount++;
      if (unit.cargo && unit.cargo.amount > 0) {
        snapshot.cargoUnitsOnBoard += unit.cargo.amount;
        addToMap(snapshot.cargoOnBoard, unit.cargo.typeId, unit.cargo.amount);
      }
    }
  }
  return snapshot;
}

function cargoSnapshot(lots: readonly CargoLot[] | undefined): CargoSnapshot {
  if (!lots || lots.length === 0) return emptyCargoSnapshot();
  const snapshot = emptyCargoSnapshot();
  for (const lot of lots) {
    snapshot.lotCount++;
    snapshot.units += lot.amount;
    addToMap(snapshot.byCargo, lot.cargoId, lot.amount);
  }
  return snapshot;
}

// --- Daily aggregation ---

interface DayBucket {
  income: number;
  expenses: number;
  net: number;
  count: number;
  incomeByCategory: Record<string, number>;
  expensesByCategory: Record<string, number>;
  purchases: number;
  purchaseSpend: number;
  sales: number;
  saleIncome: number;
  runningCost: number;
  maintenance: number;
  service: number;
  deliveries: number;
  deliveryIncome: number;
  deliveredUnits: number;
  deliveredByCargo: Record<string, number>;
  deliveryRecords: number;
}

function emptyBucket(): DayBucket {
  return {
    income: 0,
    expenses: 0,
    net: 0,
    count: 0,
    incomeByCategory: {},
    expensesByCategory: {},
    purchases: 0,
    purchaseSpend: 0,
    sales: 0,
    saleIncome: 0,
    runningCost: 0,
    maintenance: 0,
    service: 0,
    deliveries: 0,
    deliveryIncome: 0,
    deliveredUnits: 0,
    deliveredByCargo: {},
    deliveryRecords: 0,
  };
}

function maxLedgerDay(ledger: readonly LedgerEntry[]): number {
  let max = -1;
  for (const entry of ledger) if (entry.day > max) max = entry.day;
  return max;
}

function maxDeliveryDay(records: readonly CargoDelivery[]): number {
  let max = -1;
  for (const record of records) if (record.day > max) max = record.day;
  return max;
}

// Build day reports from a report source. Pure: input objects are not changed.
export function buildCompanyReports(
  source: ReportSource,
  options: ReportOptions = {},
): CompanyReports {
  const sourceErrors = validateSource(source);
  const optionErrors = validateOptions(options);
  const errors = [...sourceErrors, ...optionErrors];
  if (errors.length > 0) throw new Error(`Invalid report input: ${errors.join(' ')}`);

  const ledger = source.ledger;
  const cargoDeliveries = options.cargoDeliveries ?? source.cargoDeliveries ?? [];
  const cargoLots = options.cargoLots ?? source.cargoLots;
  const vehicles = source.vehicles;

  const dataMaxDay = Math.max(
    maxLedgerDay(ledger),
    maxDeliveryDay(cargoDeliveries),
    options.currentDay ?? source.currentDay ?? 0,
  );
  const maxDay = dataMaxDay < 0 ? 0 : dataMaxDay;
  const fromDay = options.fromDay ?? 0;
  const toDay = options.toDay ?? maxDay;
  if (fromDay > toDay) {
    throw new Error('Invalid report input: Report fromDay must not be after toDay.');
  }

  const daySpan = toDay - fromDay + 1;
  const buckets: DayBucket[] = [];
  for (let i = 0; i < daySpan; i++) buckets.push(emptyBucket());
  const bucketAt = (day: number): DayBucket | null => {
    if (day < fromDay || day > toDay) return null;
    return buckets[day - fromDay];
  };

  // Ledger entries: bucket by day; entries before fromDay or after toDay still count for cash
  // and fleet reconstruction where needed.
  const purchaseDays: number[] = [];
  const saleDays: number[] = [];
  let ledgerNetOnOrAfterFrom = 0;
  for (const entry of ledger) {
    if (entry.day >= fromDay) ledgerNetOnOrAfterFrom += entry.amount;
    const bucket = bucketAt(entry.day);
    if (entry.category === 'vehicle_purchase') purchaseDays.push(entry.day);
    if (entry.category === 'vehicle_sale') saleDays.push(entry.day);
    if (!bucket) continue;
    bucket.count++;
    if (entry.amount > 0) {
      bucket.income = roundCents(bucket.income + entry.amount);
      addToMap(bucket.incomeByCategory, entry.category, entry.amount);
    } else if (entry.amount < 0) {
      bucket.expenses = roundCents(bucket.expenses - entry.amount);
      addToMap(bucket.expensesByCategory, entry.category, -entry.amount);
    }
    bucket.net = roundCents(bucket.net + entry.amount);
    if (entry.category === 'vehicle_purchase') {
      bucket.purchases++;
      bucket.purchaseSpend = roundCents(bucket.purchaseSpend + Math.abs(entry.amount));
    } else if (entry.category === 'vehicle_sale') {
      bucket.sales++;
      bucket.saleIncome = roundCents(bucket.saleIncome + Math.max(0, entry.amount));
    } else if (entry.category === 'running_cost') {
      bucket.runningCost = roundCents(bucket.runningCost + Math.abs(entry.amount));
    } else if (entry.category === 'maintenance') {
      bucket.maintenance = roundCents(bucket.maintenance + Math.abs(entry.amount));
    } else if (entry.category === 'service') {
      bucket.service = roundCents(bucket.service + Math.abs(entry.amount));
    } else if (entry.category === 'delivery') {
      bucket.deliveries++;
      bucket.deliveryIncome = roundCents(bucket.deliveryIncome + Math.max(0, entry.amount));
    }
  }

  for (const record of cargoDeliveries) {
    const bucket = bucketAt(record.day);
    if (!bucket) continue;
    bucket.deliveryRecords++;
    bucket.deliveredUnits += record.units;
    addToMap(bucket.deliveredByCargo, record.cargoId, record.units);
  }

  const currentCash = source.money ?? source.company?.cash ?? 0;
  const openingCash =
    options.openingCash !== undefined
      ? roundCents(options.openingCash)
      : roundCents(currentCash - ledgerNetOnOrAfterFrom);

  const currentFleetCount = Array.isArray(vehicles) ? vehicles.length : 0;
  // Reconstruct end-of-day fleet count: remove purchases after the day, add back sales after it.
  const fleetCountAt = (day: number): number => {
    let count = currentFleetCount;
    for (const purchaseDay of purchaseDays) if (purchaseDay > day) count--;
    for (const saleDay of saleDays) if (saleDay > day) count++;
    return Math.max(0, count);
  };

  const includeEmpty = options.includeEmptyDays !== false;
  const days: DailyReport[] = [];
  let cash = openingCash;
  const totals = {
    income: 0,
    expenses: 0,
    profit: 0,
    ledgerEntryCount: 0,
    vehiclePurchases: 0,
    purchaseSpend: 0,
    vehicleSales: 0,
    saleIncome: 0,
    deliveredUnits: 0,
    deliveries: 0,
    deliveryIncome: 0,
  };
  const incomeByCategory: Record<string, number> = {};
  const expensesByCategory: Record<string, number> = {};

  for (let i = 0; i < buckets.length; i++) {
    const day = fromDay + i;
    const bucket = buckets[i];
    cash = roundCents(cash + bucket.net);
    const hasActivity =
      bucket.count > 0 ||
      bucket.deliveryRecords > 0 ||
      bucket.purchases > 0 ||
      bucket.sales > 0;
    if (!includeEmpty && !hasActivity) continue;
    const profit = roundCents(bucket.income - bucket.expenses);
    for (const [category, amount] of Object.entries(bucket.incomeByCategory)) {
      addToMap(incomeByCategory, category, amount);
    }
    for (const [category, amount] of Object.entries(bucket.expensesByCategory)) {
      addToMap(expensesByCategory, category, amount);
    }
    totals.income = roundCents(totals.income + bucket.income);
    totals.expenses = roundCents(totals.expenses + bucket.expenses);
    totals.profit = roundCents(totals.profit + profit);
    totals.ledgerEntryCount += bucket.count;
    totals.vehiclePurchases += bucket.purchases;
    totals.purchaseSpend = roundCents(totals.purchaseSpend + bucket.purchaseSpend);
    totals.vehicleSales += bucket.sales;
    totals.saleIncome = roundCents(totals.saleIncome + bucket.saleIncome);
    totals.deliveredUnits += bucket.deliveredUnits;
    totals.deliveries += bucket.deliveries;
    totals.deliveryIncome = roundCents(totals.deliveryIncome + bucket.deliveryIncome);
    days.push({
      day,
      income: bucket.income,
      expenses: bucket.expenses,
      profit,
      cash,
      ledgerEntryCount: bucket.count,
      incomeByCategory: { ...bucket.incomeByCategory },
      expensesByCategory: { ...bucket.expensesByCategory },
      fleet: {
        vehicleCount: fleetCountAt(day),
        vehiclePurchases: bucket.purchases,
        purchaseSpend: bucket.purchaseSpend,
        vehicleSales: bucket.sales,
        saleIncome: bucket.saleIncome,
        runningCost: bucket.runningCost,
        maintenance: bucket.maintenance,
        service: bucket.service,
      },
      cargo: {
        deliveries: bucket.deliveries,
        deliveryIncome: bucket.deliveryIncome,
        deliveredUnits: bucket.deliveredUnits,
        deliveredByCargo: { ...bucket.deliveredByCargo },
        deliveryRecords: bucket.deliveryRecords,
      },
    });
  }

  return {
    fromDay,
    toDay,
    openingCash,
    closingCash: roundCents(cash),

    days,
    totals,
    incomeByCategory,
    expensesByCategory,
    fleetSnapshot: fleetSnapshot(vehicles),
    cargoSnapshot: cargoSnapshot(cargoLots),
  };
}

// Convenience wrapper for a live GameState. Cargo lots and delivery records are optional
// because GameState does not store them yet.
export function buildGameReports(
  state: GameState,
  options: ReportOptions = {},
): CompanyReports {
  return buildCompanyReports(
    {
      ledger: state.ledger,
      money: state.money,
      company: { cash: state.company?.cash },
      vehicles: state.vehicles,
      routes: state.routes,
      cargoLots: options.cargoLots,
      cargoDeliveries: options.cargoDeliveries,
      currentDay: options.currentDay ?? state.day,
    },
    options,
  );
}

// Graph-ready series from a report: one array per metric, aligned with days[].
export function reportsToGraph(report: CompanyReports): ReportGraphSeries {
  if (!isRecord(report) || !Array.isArray(report.days)) {
    throw new Error('Graph data needs a company report.');
  }
  const series: ReportGraphSeries = {
    days: [],
    income: [],
    expenses: [],
    profit: [],
    cash: [],
    fleetVehicles: [],
    vehiclePurchases: [],
    purchaseSpend: [],
    vehicleSales: [],
    saleIncome: [],
    runningCost: [],
    cargoDeliveredUnits: [],
    cargoDeliveryIncome: [],
    incomeByCategory: {},
    expensesByCategory: {},
  };
  const incomeCats = new Set<string>();
  const expenseCats = new Set<string>();
  for (const row of report.days) {
    series.days.push(row.day);
    series.income.push(row.income);
    series.expenses.push(row.expenses);
    series.profit.push(row.profit);
    series.cash.push(row.cash);
    series.fleetVehicles.push(row.fleet.vehicleCount);
    series.vehiclePurchases.push(row.fleet.vehiclePurchases);
    series.purchaseSpend.push(row.fleet.purchaseSpend);
    series.vehicleSales.push(row.fleet.vehicleSales);
    series.saleIncome.push(row.fleet.saleIncome);
    series.runningCost.push(row.fleet.runningCost);
    series.cargoDeliveredUnits.push(row.cargo.deliveredUnits);
    series.cargoDeliveryIncome.push(row.cargo.deliveryIncome);
    for (const category of Object.keys(row.incomeByCategory)) incomeCats.add(category);
    for (const category of Object.keys(row.expensesByCategory)) expenseCats.add(category);
  }
  for (const category of [...incomeCats].sort()) {
    series.incomeByCategory[category] = report.days.map((row) => row.incomeByCategory[category] ?? 0);
  }
  for (const category of [...expenseCats].sort()) {
    series.expensesByCategory[category] = report.days.map((row) => row.expensesByCategory[category] ?? 0);
  }
  return series;
}

// Category totals over a day range, for callers that only need the split.
export function categoryTotals(
  report: CompanyReports,
): { income: Array<{ category: string; amount: number }>; expenses: Array<{ category: string; amount: number }> } {
  if (!isRecord(report) || !isRecord(report.incomeByCategory) || !isRecord(report.expensesByCategory)) {
    throw new Error('Category totals need a company report.');
  }
  return {
    income: Object.entries(report.incomeByCategory)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category)),
    expenses: Object.entries(report.expensesByCategory)
      .map(([category, amount]) => ({ category, amount }))
      .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category)),
  };
}

// Category helper names kept close to the ledger module for typed callers.
export const REPORT_CATEGORY_KINDS: Readonly<Record<string, 'income' | 'expense'>> = Object.fromEntries([
  ...(['delivery', 'vehicle_sale', 'loan_received', 'contract_reward', 'other_income'] as const).map(
    (category) => [category, 'income' as const],
  ),
  ...([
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
  ] as const).map((category) => [category, 'expense' as const]),
]);

export function reportCategoryKind(category: string): 'income' | 'expense' | null {
  if (isIncomeCategory(category)) return 'income';
  if (isExpenseCategory(category)) return 'expense';
  return null;
}

// Type guard for callers that want to check a LedgerCategory against the report split.
export function isReportCategory(category: unknown): category is LedgerCategory {
  return typeof category === 'string' && (isIncomeCategory(category) || isExpenseCategory(category));
}
