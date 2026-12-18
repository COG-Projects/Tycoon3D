import { describe, expect, test } from 'bun:test';
import {
  buildCompanyReports,
  buildGameReports,
  categoryTotals,
  isReportCategory,
  reportCategoryKind,
  reportsToGraph,
  type CargoDelivery,
  type ReportSource,
} from '../../src/sim/economy/reports';
import type { CargoLot, VehicleState } from '../../src/sim/fleet/types';
import type { GameState, LedgerEntry } from '../../src/sim/types';

function ledgerEntry(
  id: number,
  day: number,
  category: string,
  amount: number,
  note = 'test',
): LedgerEntry {
  return { id, day, category, amount, refId: null, note };
}

function vehicle(
  id: number,
  transport: VehicleState['transport'],
  cargo: Array<{ typeId: string; amount: number }> = [],
  unitCount = 1,
): VehicleState {
  const units = Array.from({ length: unitCount }, (_, index) => ({
    id: id * 10 + index,
    typeId: 'test_unit',
    condition: 1,
    mileage: 0,
    ageTicks: 0,
    cargo: cargo[index] ? { typeId: cargo[index].typeId, amount: cargo[index].amount } : null,
  }));
  return {
    id,
    name: `Vehicle ${id}`,
    transport,
    typeId: 'test_type',
    units,
    routeId: null,
    groupId: null,
    tile: { x: 0, y: 0 },
    lastDir: 0,
    currentOrder: -1,
    path: [],
    pathIndex: 0,
    progress: 0,
    status: 'idle',
    dwellTicks: 0,
    dwellReason: null,
    alert: null,
    tripDistance: 0,
    tripTicks: 0,
    ticksActive: 0,
    trips: 0,
    incomeTotal: 0,
    runningCostTotal: 0,
  } as VehicleState;
}

function lot(id: number, cargoId: string, amount: number): CargoLot {
  return {
    id,
    cargoId,
    amount,
    ageTicks: 0,
    sourceId: null,
    stopId: null,
    ownerCompanyId: null,
  };
}

function sampleSource(): ReportSource {
  const ledger: LedgerEntry[] = [
    ledgerEntry(1, 0, 'delivery', 120),
    ledgerEntry(2, 0, 'running_cost', -30),
    ledgerEntry(3, 0, 'vehicle_purchase', -200),
    ledgerEntry(4, 1, 'delivery', 80),
    ledgerEntry(5, 1, 'running_cost', -20),
    ledgerEntry(6, 1, 'maintenance', -10),
    ledgerEntry(7, 2, 'vehicle_sale', 150),
    ledgerEntry(8, 2, 'other_expense', -25),
    ledgerEntry(9, 2, 'delivery', 60),
  ];
  const deliveries: CargoDelivery[] = [
    { day: 0, cargoId: 'grain', units: 12 },
    { day: 0, cargoId: 'flour', units: 3 },
    { day: 1, cargoId: 'bread', units: 7 },
  ];
  const vehicles = [
    vehicle(1, 'truck', [{ typeId: 'grain', amount: 4 }]),
    vehicle(2, 'train', [{ typeId: 'flour', amount: 2 }], 2),
  ];
  return {
    ledger,
    money: 625,
    vehicles,
    cargoLots: [lot(1, 'grain', 8), lot(2, 'flour', 5)],
    cargoDeliveries: deliveries,
  };
}

function expectThrows(fn: () => unknown, part: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  expect((caught as Error).message).toContain(part);
}

describe('ECO-005 reports and graph data', () => {
  test('aggregates income, expenses and profit by day with category splits', () => {
    const report = buildCompanyReports(sampleSource());
    expect(report.fromDay).toBe(0);
    expect(report.toDay).toBe(2);
    expect(report.openingCash).toBe(500);
    expect(report.closingCash).toBe(625);
    expect(report.days.map((row) => row.day)).toEqual([0, 1, 2]);

    const [day0, day1, day2] = report.days;
    expect(day0.income).toBe(120);
    expect(day0.expenses).toBe(230);
    expect(day0.profit).toBe(-110);
    expect(day0.cash).toBe(390);
    expect(day0.ledgerEntryCount).toBe(3);
    expect(day0.incomeByCategory).toEqual({ delivery: 120 });
    expect(day0.expensesByCategory).toEqual({ running_cost: 30, vehicle_purchase: 200 });

    expect(day1.income).toBe(80);
    expect(day1.expenses).toBe(30);
    expect(day1.profit).toBe(50);
    expect(day1.cash).toBe(440);

    expect(day2.income).toBe(210);
    expect(day2.expenses).toBe(25);
    expect(day2.profit).toBe(185);
    expect(day2.cash).toBe(625);

    expect(report.totals).toEqual({
      income: 410,
      expenses: 285,
      profit: 125,
      ledgerEntryCount: 9,
      vehiclePurchases: 1,
      purchaseSpend: 200,
      vehicleSales: 1,
      saleIncome: 150,
      deliveredUnits: 22,
      deliveries: 3,
      deliveryIncome: 260,
    });
    expect(report.incomeByCategory).toEqual({ delivery: 260, vehicle_sale: 150 });
    expect(report.expensesByCategory).toEqual({
      running_cost: 50,
      vehicle_purchase: 200,
      maintenance: 10,
      other_expense: 25,
    });
    expect(categoryTotals(report).expenses[0]).toEqual({ category: 'vehicle_purchase', amount: 200 });
    expect(categoryTotals(report).income[0]).toEqual({ category: 'delivery', amount: 260 });
  });

  test('aggregates fleet and cargo by day and keeps current snapshots', () => {
    const report = buildCompanyReports(sampleSource());

    expect(report.days.map((row) => row.fleet.vehicleCount)).toEqual([3, 3, 2]);
    expect(report.days[0].fleet.vehiclePurchases).toBe(1);
    expect(report.days[0].fleet.purchaseSpend).toBe(200);
    expect(report.days[0].fleet.runningCost).toBe(30);
    expect(report.days[1].fleet.runningCost).toBe(20);
    expect(report.days[1].fleet.maintenance).toBe(10);
    expect(report.days[2].fleet.vehicleSales).toBe(1);
    expect(report.days[2].fleet.saleIncome).toBe(150);

    expect(report.days.map((row) => row.cargo.deliveries)).toEqual([1, 1, 1]);
    expect(report.days.map((row) => row.cargo.deliveryIncome)).toEqual([120, 80, 60]);
    expect(report.days[0].cargo.deliveredUnits).toBe(15);
    expect(report.days[0].cargo.deliveredByCargo).toEqual({ grain: 12, flour: 3 });
    expect(report.days[0].cargo.deliveryRecords).toBe(2);
    expect(report.days[1].cargo.deliveredByCargo).toEqual({ bread: 7 });
    expect(report.days[2].cargo.deliveredUnits).toBe(0);

    expect(report.fleetSnapshot).toEqual({
      vehicleCount: 2,
      unitCount: 3,
      byTransport: { truck: 1, train: 1, plane: 0, boat: 0 },
      cargoUnitsOnBoard: 6,
      cargoOnBoard: { grain: 4, flour: 2 },
    });
    expect(report.cargoSnapshot).toEqual({
      lotCount: 2,
      units: 13,
      byCargo: { grain: 8, flour: 5 },
    });
  });

  test('exposes graph series without UI coupling and handles day ranges', () => {
    const report = buildCompanyReports(sampleSource());
    const graph = reportsToGraph(report);
    expect(graph.days).toEqual([0, 1, 2]);
    expect(graph.income).toEqual([120, 80, 210]);
    expect(graph.expenses).toEqual([230, 30, 25]);
    expect(graph.profit).toEqual([-110, 50, 185]);
    expect(graph.cash).toEqual([390, 440, 625]);
    expect(graph.fleetVehicles).toEqual([3, 3, 2]);
    expect(graph.vehiclePurchases).toEqual([1, 0, 0]);
    expect(graph.purchaseSpend).toEqual([200, 0, 0]);
    expect(graph.vehicleSales).toEqual([0, 0, 1]);
    expect(graph.saleIncome).toEqual([0, 0, 150]);
    expect(graph.runningCost).toEqual([30, 20, 0]);
    expect(graph.cargoDeliveredUnits).toEqual([15, 7, 0]);
    expect(graph.cargoDeliveryIncome).toEqual([120, 80, 60]);
    expect(graph.incomeByCategory.delivery).toEqual([120, 80, 60]);
    expect(graph.incomeByCategory.vehicle_sale).toEqual([0, 0, 150]);
    expect(graph.expensesByCategory.vehicle_purchase).toEqual([200, 0, 0]);
    expect(graph.expensesByCategory.other_expense).toEqual([0, 0, 25]);

    // Range starting mid-history derives opening cash from earlier days.
    const ranged = buildCompanyReports(sampleSource(), { fromDay: 1, toDay: 1 });
    expect(ranged.openingCash).toBe(390);
    expect(ranged.closingCash).toBe(440);
    expect(ranged.days).toHaveLength(1);
    expect(ranged.days[0].cash).toBe(440);
    expect(ranged.incomeByCategory).toEqual({ delivery: 80 });

    // Explicit opening cash overrides the derived value.
    const explicit = buildCompanyReports(sampleSource(), {
      fromDay: 1,
      toDay: 2,
      openingCash: 400,
    });
    expect(explicit.openingCash).toBe(400);
    expect(explicit.days.map((row) => row.cash)).toEqual([450, 635]);
    expect(explicit.closingCash).toBe(635);

    // Empty days in the middle are kept by default and skippable on request.
    const skipping = buildCompanyReports(sampleSource(), { includeEmptyDays: false });
    expect(skipping.days.map((row) => row.day)).toEqual([0, 1, 2]);
    const sparse = buildCompanyReports(
      {
        ledger: [ledgerEntry(1, 0, 'delivery', 100), ledgerEntry(2, 2, 'running_cost', -40)],
        money: 60,
      },
      { includeEmptyDays: false, toDay: 4 },
    );
    expect(sparse.days.map((row) => row.day)).toEqual([0, 2]);
    expect(sparse.days.map((row) => row.cash)).toEqual([100, 60]);
    expect(sparse.closingCash).toBe(60);
    expect(sparse.openingCash).toBe(0);
  });

  test('covers empty periods with zero rows and stable graph arrays', () => {
    const empty = buildCompanyReports({ ledger: [], money: 250 }, { fromDay: 2, toDay: 4 });
    expect(empty.fromDay).toBe(2);
    expect(empty.toDay).toBe(4);
    expect(empty.openingCash).toBe(250);
    expect(empty.closingCash).toBe(250);
    expect(empty.days.map((row) => row.day)).toEqual([2, 3, 4]);
    for (const row of empty.days) {
      expect(row.income).toBe(0);
      expect(row.expenses).toBe(0);
      expect(row.profit).toBe(0);
      expect(row.cash).toBe(250);
      expect(row.ledgerEntryCount).toBe(0);
      expect(row.fleet.vehicleCount).toBe(0);
      expect(row.cargo.deliveredUnits).toBe(0);
    }
    expect(empty.totals.income).toBe(0);
    expect(empty.totals.expenses).toBe(0);
    expect(empty.totals.profit).toBe(0);
    expect(empty.incomeByCategory).toEqual({});
    expect(empty.expensesByCategory).toEqual({});
    expect(empty.fleetSnapshot.vehicleCount).toBe(0);
    expect(empty.fleetSnapshot.byTransport).toEqual({ truck: 0, train: 0, plane: 0, boat: 0 });
    expect(empty.cargoSnapshot).toEqual({ lotCount: 0, units: 0, byCargo: {} });

    const graph = reportsToGraph(empty);
    expect(graph.days).toEqual([2, 3, 4]);
    expect(graph.income).toEqual([0, 0, 0]);
    expect(graph.expenses).toEqual([0, 0, 0]);
    expect(graph.profit).toEqual([0, 0, 0]);
    expect(graph.cash).toEqual([250, 250, 250]);
    expect(graph.cargoDeliveredUnits).toEqual([0, 0, 0]);
    expect(graph.incomeByCategory).toEqual({});
    expect(graph.expensesByCategory).toEqual({});

    // No ledger and no range: one zero day at 0.
    const noData = buildCompanyReports({ ledger: [] });
    expect(noData.fromDay).toBe(0);
    expect(noData.toDay).toBe(0);
    expect(noData.days).toHaveLength(1);
    expect(noData.days[0].cash).toBe(0);
    expect(noData.closingCash).toBe(0);

    // A current day later than all activity produces trailing zero rows.
    const trailing = buildCompanyReports(
      { ledger: [ledgerEntry(1, 0, 'delivery', 50)], money: 50, currentDay: 3 },
    );
    expect(trailing.days.map((row) => row.day)).toEqual([0, 1, 2, 3]);
    expect(trailing.days.map((row) => row.cash)).toEqual([50, 50, 50, 50]);
    expect(trailing.days[3].income).toBe(0);

    // Empty days are preserved before and after a ranged period.
    const early = buildCompanyReports({ ledger: [], money: 10 }, { fromDay: 0, toDay: 2 });
    expect(early.days.map((row) => row.day)).toEqual([0, 1, 2]);
    expect(early.closingCash).toBe(10);
  });

  test('builds from a GameState wrapper and validates bad inputs', () => {
    const source = sampleSource();
    const state = {
      ledger: source.ledger,
      money: source.money,
      company: { cash: 625 },
      vehicles: source.vehicles,
      routes: [],
      day: 2,
    } as unknown as GameState;
    const fromState = buildGameReports(state, {
      cargoLots: source.cargoLots,
      cargoDeliveries: source.cargoDeliveries,
    });
    expect(fromState.totals.profit).toBe(125);
    expect(fromState.days).toHaveLength(3);
    expect(fromState.cargoSnapshot.units).toBe(13);

    // Company cash is the fallback when money is absent.
    const companyOnly = buildCompanyReports({
      ledger: [ledgerEntry(1, 0, 'delivery', 40)],
      company: { cash: 90 },
    });
    expect(companyOnly.openingCash).toBe(50);
    expect(companyOnly.closingCash).toBe(90);

    expectThrows(() => buildCompanyReports(null as unknown as ReportSource), 'Report source must be an object');
    expectThrows(
      () => buildCompanyReports({ ledger: 'nope' as unknown as LedgerEntry[] }),
      'ledger must be a list',
    );
    expectThrows(
      () => buildCompanyReports({ ledger: [{ ...ledgerEntry(1, 0, 'delivery', 10), day: -1 }] }),
      'day must be a non-negative integer',
    );
    expectThrows(
      () => buildCompanyReports({ ledger: [], cargoDeliveries: [{ day: 0, cargoId: '', units: 1 }] }),
      'cargoId must be a non-empty string',
    );
    expectThrows(
      () => buildCompanyReports(sampleSource(), { fromDay: 3, toDay: 1 }),
      'fromDay must not be after toDay',
    );
    expectThrows(
      () => buildCompanyReports(sampleSource(), { openingCash: Number.NaN }),
      'openingCash must be a finite number',
    );
    expectThrows(() => reportsToGraph({} as never), 'needs a company report');

    expect(reportCategoryKind('delivery')).toBe('income');
    expect(reportCategoryKind('running_cost')).toBe('expense');
    expect(reportCategoryKind('bogus')).toBeNull();
    expect(isReportCategory('maintenance')).toBe(true);
    expect(isReportCategory('bogus')).toBe(false);
  });
});
