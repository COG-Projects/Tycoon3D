// QA-004 — 20-year AI soak test.
//
// Runs three rival AI companies headless for 20 game years (7300 days) on a small
// truck world. Every day each rival pays shared daily running costs and delivers cargo
// on its routes through the shared payment engine. Every 30 days each rival runs the
// RIV-003 fleet manager (grow, recover, replace, sell). The soak reports rival profits,
// costs and market share, and checks:
// - no crashes: every manager call and action completes without a throw
// - no deadlocks: every rival keeps a valid route, a vehicle and deliveries every year
// - no hidden bonuses: cash always equals opening cash plus the sum of ledger entries,
//   and every purchase, running cost and delivery matches the shared player rules
// - no runaway money: yearly profit and final cash stay inside fixed bounds
// - fairness guards fail the test when a cost or rule difference is injected.

import { describe, expect, test } from 'bun:test';

import { COSTS } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { calculatePayment } from '../../src/sim/cargo/payments';
import { quoteVehicleResale } from '../../src/sim/economy/resale';
import { reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import { buyVehicle, FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';
import { getRunningCostPerDay } from '../../src/sim/fleet/stats';
import type { VehicleState } from '../../src/sim/fleet/types';
import {
  addRivalRoute,
  advanceRivalDay,
  buyRivalVehicle,
  createRivalCompany,
  recordRivalDelivery,
  validateRivalCompany,
  type RivalCompanyState,
} from '../../src/sim/rivals/company';
import { manageRivalFleet } from '../../src/sim/rivals/fleet';
import {
  createRivalMarketState,
  marketShareView,
  recordMarketDeliveryAtTile,
  type MarketCompany,
  type RivalMarketState,
} from '../../src/sim/rivals/market';
import type { GameState, IndustryState, TileCoord } from '../../src/sim/types';
import { createUnlockState, type VehicleRegistry } from '../../src/sim/unlocks/registry';

const REGISTRY: VehicleRegistry = FLEET_VEHICLE_REGISTRY;
const TRUCK_TYPE_ID = 'small_truck';
const TRUCK_CAPACITY = 10;
const TRIP_AMOUNT = 8;
const YEARS = 20;
const DAYS = YEARS * 365;
const ROUTE_CAP = 3;
const MANAGE_INTERVAL_DAYS = 30;

const ALLOWED_CATEGORIES = new Set([
  'vehicle_purchase',
  'vehicle_sale',
  'running_cost',
  'delivery',
  'loan_received',
  'loan_repayment',
  'station_build',
  'infrastructure_build',
]);

function makeWorld(): GameState {
  const size = 30;
  const heights = new Array<number>(size * size).fill(1);
  const roads = new Array<boolean>(size * size).fill(false);
  for (let x = 0; x < size; x++) roads[10 * size + x] = true;
  const rect = (x: number, y: number): TileCoord[] => [
    { x, y },
    { x: x + 1, y },
    { x, y: y + 1 },
    { x: x + 1, y: y + 1 },
  ];
  const industries: IndustryState[] = [
    { id: 1, typeId: 'farm', tile: { x: 2, y: 5 }, rotation: 0, tiles: rect(2, 5), stock: 0, inputStock: 0 },
    { id: 2, typeId: 'mill', tile: { x: 21, y: 5 }, rotation: 0, tiles: rect(21, 5), stock: 0, inputStock: 0 },
  ];
  const money = SETTINGS.startingMoney;
  return {
    version: 12,
    seed: 1,
    mapSize: size,
    heights,
    roads,
    money,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 1000,
    industries,
    towns: [],
    depots: [{ id: 9001, tile: { x: 4, y: 4 }, orientation: 0 }],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: money, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function unitTypes(vehicle: VehicleState) {
  return vehicle.units.map((unit) => {
    const type = REGISTRY.byId.get(unit.typeId);
    if (!type) throw new Error(`Unknown vehicle type in registry: ${unit.typeId}.`);
    return type;
  });
}

function purchaseCostOf(vehicle: VehicleState): number {
  return unitTypes(vehicle).reduce((sum, type) => sum + type.purchaseCost, 0);
}

function dailyCostOf(vehicle: VehicleState): number {
  const total = unitTypes(vehicle).reduce((sum, type) => sum + getRunningCostPerDay(type), 0);
  return Math.round(total * 100) / 100;
}

function tripTicksFor(vehicle: VehicleState, distanceTiles: number): number {
  const speed = Math.max(...unitTypes(vehicle).map((type) => type.speedTilesPerSec));
  return Math.max(1, Math.ceil((distanceTiles / speed) * SETTINGS.ticksPerSecond));
}

// Fairness audit. Returns one message per rule or cost difference. A clean company
// returns an empty list. Every delivery entry must have a payment quote from the shared
// CRG-010 engine kept by the soak caller, so a hidden delivery bonus is caught too.
function auditCompany(
  company: RivalCompanyState,
  openingCash: number,
  expectedDeliveryPayments: ReadonlyMap<number, number>,
  expectedSaleProceeds: ReadonlyMap<number, number>,
  world?: GameState,
): string[] {
  const errors: string[] = [];

  const cashCheck = reconcileCash(company.ledger, openingCash, company.cash);
  if (!cashCheck.balanced) {
    errors.push(
      `Cash does not reconcile: expected ${cashCheck.expectedCash}, got ${cashCheck.currentCash} (difference ${cashCheck.difference}).`,
    );
  }
  for (const error of validateLedger(company.ledger, company.nextId)) {
    errors.push(`Ledger: ${error}`);
  }

  const purchaseEntryByVehicle = new Map<number, (typeof company.ledger)[number]>();
  const saleEntryByVehicle = new Map<number, (typeof company.ledger)[number]>();
  const lastRunningByVehicle = new Map<number, (typeof company.ledger)[number]>();
  for (const entry of company.ledger) {
    if (!ALLOWED_CATEGORIES.has(entry.category)) {
      errors.push(`Unexpected ledger category ${entry.category} (id ${entry.id}).`);
      continue;
    }
    if (!Number.isFinite(entry.amount) || entry.amount === 0) {
      errors.push(`Ledger entry ${entry.id} has an invalid amount ${String(entry.amount)}.`);
    }
    if (entry.category === 'vehicle_purchase') {
      if (entry.amount >= 0) errors.push(`Purchase entry ${entry.id} must be an expense.`);
      if (entry.refId !== null) purchaseEntryByVehicle.set(entry.refId, entry);
    } else if (entry.category === 'vehicle_sale') {
      if (entry.amount <= 0) errors.push(`Sale entry ${entry.id} must be income.`);
      if (entry.refId !== null) saleEntryByVehicle.set(entry.refId, entry);
      if (entry.refId !== null) {
        const expected = expectedSaleProceeds.get(entry.id);
        if (expected === undefined) {
          errors.push(`Sale entry ${entry.id} has no shared resale quote.`);
        } else if (entry.amount !== expected) {
          errors.push(`Sale entry ${entry.id} pays ${entry.amount}, shared resale model says ${expected}.`);
        }
      }
    } else if (entry.category === 'running_cost') {
      if (entry.amount >= 0) errors.push(`Running cost entry ${entry.id} must be an expense.`);
      if (entry.refId !== null) lastRunningByVehicle.set(entry.refId, entry);
    } else if (entry.category === 'delivery') {
      const expected = expectedDeliveryPayments.get(entry.id);
      if (expected === undefined) {
        errors.push(`Delivery entry ${entry.id} has no shared payment quote (hidden bonus).`);
      } else if (entry.amount !== expected) {
        errors.push(`Delivery entry ${entry.id} pays ${entry.amount}, shared payment engine says ${expected}.`);
      }
    } else if (entry.category === 'station_build') {
      // RIV-013 fairness: a rival truck stop costs the same as a player truck stop and
      // its ledger entry must reference a real world stop.
      if (entry.amount >= 0) errors.push(`Station build entry ${entry.id} must be an expense.`);
      if (entry.amount !== -COSTS.stationBuild) {
        errors.push(
          `Station build entry ${entry.id} pays ${-entry.amount}, shared station cost is ${COSTS.stationBuild}.`,
        );
      }
      const refId = entry.refId;
      if (refId === null || !(world?.stations ?? []).some((stop) => stop.id === refId)) {
        errors.push(`Station build entry ${entry.id} has no real world stop ${String(refId)}.`);
      }
    } else if (entry.category === 'infrastructure_build') {
      // RIV-013 fairness: rail stations, track, docks and airports are real world records.
      if (entry.amount >= 0) errors.push(`Infrastructure build entry ${entry.id} must be an expense.`);
      const refId = entry.refId;
      const placed =
        refId !== null &&
        ((world?.stations ?? []).some((stop) => stop.id === refId) ||
          (world?.railStations?.stations ?? []).some((stop) => stop.id === refId) ||
          (world?.docks?.docks ?? []).some((stop) => stop.id === refId) ||
          (world?.airports?.airports ?? []).some((stop) => stop.id === refId));
      if (!placed) {
        errors.push(
          `Infrastructure build entry ${entry.id} has no real world stop or track ${String(refId)}.`,
        );
      }
    }
  }

  // Every vehicle in the fleet must have paid the shared registry price and the shared
  // per-unit daily running cost.
  for (const vehicle of company.vehicles) {
    const expectedPurchase = purchaseCostOf(vehicle);
    const purchase = purchaseEntryByVehicle.get(vehicle.id);
    if (!purchase) {
      errors.push(`Vehicle ${vehicle.id} (${vehicle.name}) has no purchase ledger entry.`);
    } else if (purchase.amount !== -expectedPurchase) {
      errors.push(
        `Vehicle ${vehicle.id} (${vehicle.typeId}) was bought for ${-purchase.amount}, shared registry price is ${expectedPurchase}.`,
      );
    }
    const expectedDaily = dailyCostOf(vehicle);
    const running = lastRunningByVehicle.get(vehicle.id);
    if (!running) {
      errors.push(`Vehicle ${vehicle.id} (${vehicle.name}) has no running cost entry.`);
    } else if (Math.abs(running.amount + expectedDaily) > 1e-6) {
      errors.push(
        `Vehicle ${vehicle.id} (${vehicle.name}) pays ${-running.amount} per day, shared fleet rule says ${expectedDaily}.`,
      );
    }
  }
  for (const vehicleId of lastRunningByVehicle.keys()) {
    if (!company.vehicles.some((vehicle) => vehicle.id === vehicleId)) {
      const purchaseEntry = purchaseEntryByVehicle.get(vehicleId);
      const saleEntry = saleEntryByVehicle.get(vehicleId);
      if (purchaseEntry && !saleEntry) {
        errors.push(`Vehicle ${vehicleId} left the fleet without a sale ledger entry.`);
      }
    }
  }

  // Every route order must point at a real stop that exists in the world.
  if (world) {
    const realStopIds = new Set<number>();
    for (const stop of world.stations ?? []) realStopIds.add(stop.id);
    for (const stop of world.railStations?.stations ?? []) realStopIds.add(stop.id);
    for (const stop of world.docks?.docks ?? []) realStopIds.add(stop.id);
    for (const stop of world.airports?.airports ?? []) realStopIds.add(stop.id);
    for (const route of company.routes) {
      for (const order of route.orders) {
        if (!realStopIds.has(order.stopId)) {
          errors.push(`Route ${route.id} order references missing stop ${order.stopId}.`);
        }
      }
    }
  }

  for (const error of validateRivalCompany(company)) errors.push(`Company: ${error}`);
  return errors;
}

interface RivalConfig {
  id: number;
  name: string;
  startingCash: number;
  tile: TileCoord;
}

const RIVALS: RivalConfig[] = [
  { id: 2, name: 'North Haulage', startingCash: SETTINGS.startingMoney, tile: { x: 24, y: 26 } },
  { id: 3, name: 'Valley Freight', startingCash: Math.round(SETTINGS.startingMoney * 1.5), tile: { x: 8, y: 26 } },
  { id: 4, name: 'Peak Logistics', startingCash: Math.round(SETTINGS.startingMoney * 0.75), tile: { x: 16, y: 26 } },
];

interface CompanyLedger {
  revenue: number;
  costs: number;
  deliveries: number;
  cargoUnits: number;
  purchaseSpend: number;
  runningSpend: number;
  infrastructureSpend: number;
}

function emptyLedger(): CompanyLedger {
  return {
    revenue: 0,
    costs: 0,
    deliveries: 0,
    cargoUnits: 0,
    purchaseSpend: 0,
    runningSpend: 0,
    infrastructureSpend: 0,
  };
}

function money(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(value)).toLocaleString('en-US')}`;
}

describe('QA-004 AI soak tests', () => {
  test('20-year AI soak reports rival profits, costs and market share without crashes, deadlocks or hidden bonuses', () => {
    const world = makeWorld();
    const rivals = new Map<number, RivalCompanyState>();
    const openingCash = new Map<number, number>();
    const expectedDeliveryPayments = new Map<number, Map<number, number>>();
    const expectedSaleProceeds = new Map<number, Map<number, number>>();
    for (const config of RIVALS) {
      const company = createRivalCompany({
        id: config.id,
        name: config.name,
        startingCash: config.startingCash,
      });
      rivals.set(config.id, company);
      openingCash.set(config.id, company.cash);
      expectedDeliveryPayments.set(config.id, new Map());
      expectedSaleProceeds.set(config.id, new Map());
    }

    const marketCompanies: MarketCompany[] = [
      { id: 1, name: 'Tycoon Transport', isPlayer: true },
      ...RIVALS.map((config) => ({ id: config.id, name: config.name, isPlayer: false })),
    ];
    let market: RivalMarketState = createRivalMarketState(marketCompanies, { mapSize: 30, day: 0 });

    const yearlyLedger = new Map<number, CompanyLedger[]>();
    const totals = new Map<number, CompanyLedger>();
    for (const config of RIVALS) {
      yearlyLedger.set(config.id, []);
      totals.set(config.id, emptyLedger());
    }

    const routeOf = (company: RivalCompanyState, vehicle: VehicleState) => {
      if (vehicle.routeId === null) return null;
      return company.routes.find((route) => route.id === vehicle.routeId) ?? null;
    };

    for (let day = 1; day <= DAYS; day++) {
      const yearIndex = Math.floor((day - 1) / 365);
      if ((day - 1) % 365 === 0) {
        for (const config of RIVALS) yearlyLedger.get(config.id)!.push(emptyLedger());
      }

      for (const config of RIVALS) {
        const company = rivals.get(config.id)!;
        const year = yearlyLedger.get(config.id)![yearIndex];

        // AI management every 30 days: grow routes, recover stuck, replace worn, sell losses.
        if (day === 1 || (day - 1) % MANAGE_INTERVAL_DAYS === 0) {
          const oldQuotes = new Map<number, number>();
          for (const vehicle of company.vehicles) {
            const quote = quoteVehicleResale(vehicle, REGISTRY);
            if (quote.ok) oldQuotes.set(vehicle.id, quote.resale);
          }
          const report = manageRivalFleet(world, company, {
            modes: ['truck'],
            maxRoutes: ROUTE_CAP,
          });
          for (const action of report.actions) {
            if (!action.ok) {
              expect(action.error).toBeString();
              continue;
            }
            if ((action.kind === 'sell_vehicle' || action.kind === 'replace_vehicle') && action.vehicleId !== undefined) {
              const quote = oldQuotes.get(action.vehicleId);
              expect(quote).toBeDefined();
              expect(action.resale).toBe(quote!);
              const saleEntry = company.ledger.find(
                (entry) => entry.category === 'vehicle_sale' && entry.refId === action.vehicleId,
              );
              expect(saleEntry).toBeDefined();
              expectedSaleProceeds.get(config.id)!.set(saleEntry!.id, quote!);
            }
          }
          expect(company.routes.length).toBeLessThanOrEqual(ROUTE_CAP);
        }

        // No deadlock: every route has a vehicle and every vehicle has a valid route.
        for (const vehicle of company.vehicles) {
          expect(vehicle.alert).toBeNull();
          const route = routeOf(company, vehicle);
          expect(route).not.toBeNull();
          expect(route!.transport).toBe('truck');
          expect(route!.orders.length).toBeGreaterThanOrEqual(2);
        }

        // Daily running cost, same rule for every company.
        const expectedDaily = company.vehicles.reduce((sum, vehicle) => sum + dailyCostOf(vehicle), 0);
        const dayResult = advanceRivalDay(company, { registry: REGISTRY });
        expect(dayResult.ok).toBe(true);
        if (!dayResult.ok) return;
        expect(dayResult.day).toBe(day);
        expect(dayResult.totalCost).toBeCloseTo(Math.round(expectedDaily * 100) / 100, 6);
        year.runningSpend += dayResult.totalCost;
        year.costs += dayResult.totalCost;
        totals.get(config.id)!.runningSpend += dayResult.totalCost;
        totals.get(config.id)!.costs += dayResult.totalCost;

        // Dispatch every vehicle on its route. Distance and trip time come from the route.
        for (const vehicle of company.vehicles) {
          const route = routeOf(company, vehicle);
          if (!route) continue;
          const pickup = route.orders[0];
          const dropoff = route.orders[1];
          const cargoId = pickup.cargoId ?? 'grain';
          const distanceTiles = Math.abs(pickup.tile.x - dropoff.tile.x) + Math.abs(pickup.tile.y - dropoff.tile.y);
          const intervalDays = Math.max(1, Math.round(distanceTiles / 8));
          if (day % intervalDays !== 0) continue;
          const amount = Math.min(TRIP_AMOUNT, TRUCK_CAPACITY);
          const tripTicks = tripTicksFor(vehicle, distanceTiles);

          const expectedPayment = calculatePayment({
            cargoId,
            amount,
            distanceTiles,
            tripTicks,
            vehicle: { transport: 'truck', unitTypes: unitTypes(vehicle) },
          });
          expect(expectedPayment.suitable).toBe(true);
          const delivered = recordRivalDelivery(
            company,
            {
              vehicleId: vehicle.id,
              cargoId,
              amount,
              distanceTiles,
              tripTicks,
            },
            { registry: REGISTRY },
          );
          expect(delivered.ok).toBe(true);
          if (!delivered.ok) return;
          expect(delivered.payment).toBe(expectedPayment.payment);
          if (delivered.payment > 0) {
            expect(delivered.ledgerEntry).not.toBeNull();
            expectedDeliveryPayments.get(config.id)!.set(delivered.ledgerEntry!.id, expectedPayment.payment);
            year.revenue += delivered.payment;
            year.deliveries += 1;
            year.cargoUnits += amount;
            totals.get(config.id)!.revenue += delivered.payment;
            totals.get(config.id)!.deliveries += 1;
            totals.get(config.id)!.cargoUnits += amount;
            market = recordMarketDeliveryAtTile(market, {
              companyId: config.id,
              cargoId,
              tile: pickup.tile,
              units: amount,
              day,
            });
          }
        }
      }

      // Year end: audit books, fleet shape and purchase spending.
      if (day % 365 === 0) {
        for (const config of RIVALS) {
          const company = rivals.get(config.id)!;
          const year = yearlyLedger.get(config.id)![yearIndex];
          // Yearly purchase spending is the sum of purchase entries made in this year.
          const purchases = company.ledger
            .filter((entry) => entry.category === 'vehicle_purchase')
            .reduce((sum, entry) => sum + -entry.amount, 0);
          const previousPurchases = totals.get(config.id)!.purchaseSpend;
          year.purchaseSpend = purchases - previousPurchases;
          year.costs += year.purchaseSpend;
          totals.get(config.id)!.purchaseSpend = purchases;
          totals.get(config.id)!.costs += year.purchaseSpend;

          // RIV-013: yearly infrastructure spending (stops, track, docks, airports) is a
          // real cost of the rival, charged through the ledger.
          const infraSpend = company.ledger
            .filter((entry) => entry.category === 'station_build' || entry.category === 'infrastructure_build')
            .reduce((sum, entry) => sum + -entry.amount, 0);
          const previousInfra = totals.get(config.id)!.infrastructureSpend;
          year.infrastructureSpend = infraSpend - previousInfra;
          year.costs += year.infrastructureSpend;
          totals.get(config.id)!.infrastructureSpend = infraSpend;
          totals.get(config.id)!.costs += year.infrastructureSpend;

          expect(company.vehicles.length).toBeGreaterThan(0);
          expect(company.routes.length).toBeGreaterThan(0);
          expect(validateRivalCompany(company)).toEqual([]);
          const errors = auditCompany(
            company,
            openingCash.get(config.id)!,
            expectedDeliveryPayments.get(config.id)!,
            expectedSaleProceeds.get(config.id)!,
            world,
          );
          expect(errors).toEqual([]);
        }
      }
    }

    expect(world.day).toBe(0);
    for (const config of RIVALS) {
      const company = rivals.get(config.id)!;
      expect(company.day).toBe(DAYS);
      expect(auditCompany(
        company,
        openingCash.get(config.id)!,
        expectedDeliveryPayments.get(config.id)!,
        expectedSaleProceeds.get(config.id)!,
        world,
      )).toEqual([]);
    }

    // RIV-013 fairness: rivals paid for real truck stops and every route uses those stops.
    expect(world.stations.length).toBeGreaterThan(0);
    const realStopIds = new Set(world.stations.map((stop) => stop.id));
    for (const config of RIVALS) {
      const company = rivals.get(config.id)!;
      expect(company.ledger.some((entry) => entry.category === 'station_build')).toBe(true);
      for (const route of company.routes) {
        for (const order of route.orders) expect(realStopIds.has(order.stopId)).toBe(true);
      }
    }

    const view = marketShareView(market);
    const lines: string[] = [];
    lines.push(`[QA-004] 20-year AI soak report — day ${DAYS} (${YEARS} years), ${RIVALS.length} AI companies`);
    lines.push('Rival profits and costs:');
    for (const config of RIVALS) {
      const company = rivals.get(config.id)!;
      const total = totals.get(config.id)!;
      const profit = total.revenue - total.costs;
      lines.push(
        `  ${config.name}: cash ${money(company.cash)}, debt ${money(company.debt)}, revenue ${money(total.revenue)}, costs ${money(total.costs)} (purchase ${money(total.purchaseSpend)}, running ${money(total.runningSpend)}, infrastructure ${money(total.infrastructureSpend)}), profit ${money(profit)}, deliveries ${total.deliveries}, cargo ${total.cargoUnits} units, routes ${company.routes.length}, vehicles ${company.vehicles.length}`,
      );
    }
    lines.push('Market share by cargo and region:');
    for (const cell of view.cells) {
      lines.push(
        `  ${cell.cargoId}/${cell.regionId}: ${cell.rows
          .map((row) => `${row.companyName} ${row.sharePercent.toFixed(2)}% (${row.units} units)`)
          .join(', ')}`,
      );
    }
    const report = lines.join('\n');
    console.log(`\n${report}`);

    expect(report).toContain('Rival profits and costs:');
    expect(report).toContain('Market share by cargo and region:');
    for (const config of RIVALS) {
      const company = rivals.get(config.id)!;
      const total = totals.get(config.id)!;
      const profit = total.revenue - total.costs;
      expect(report).toContain(config.name);
      expect(report).toContain(`cash ${money(company.cash)}`);
      expect(report).toContain(`profit ${money(profit)}`);
      // Fair profit: every rival earns more than it spends over 20 years.
      expect(profit).toBeGreaterThan(0);
      expect(total.revenue).toBeGreaterThan(total.runningSpend);
      // RIV-013: rivals now pay for their stops and share the map with real rival
      // stations, so growth is a little slower than the old free-infrastructure soak.
      expect(total.deliveries).toBeGreaterThan(2000);
      expect(total.cargoUnits).toBeGreaterThan(2000 * TRIP_AMOUNT);
      // No hidden bonuses: cash equals opening cash plus the ledger sum.
      expect(reconcileCash(company.ledger, openingCash.get(config.id)!, company.cash).balanced).toBe(true);
      expect(company.debt).toBe(0);
      // No runaway money.
      expect(company.cash).toBeLessThan(10_000_000);
      expect(total.revenue).toBeLessThan(10_000_000);
    }

    // Market share is reported per cargo and region and adds up to 100 percent.
    expect(view.cells.length).toBeGreaterThan(0);
    for (const cell of view.cells) {
      const shareSum = cell.rows.reduce((sum, row) => sum + row.share, 0);
      expect(shareSum).toBeCloseTo(1, 6);
      for (const row of cell.rows) expect(report).toContain(`${row.companyName} ${row.sharePercent.toFixed(2)}%`);
    }
    const rivalNames = RIVALS.map((config) => config.name);
    for (const name of rivalNames) {
      expect(view.rows.some((row) => row.companyName === name && row.units > 0)).toBe(true);
    }

    // Yearly timeline: 20 years per rival, steady profit, never exponential.
    for (const config of RIVALS) {
      const years = yearlyLedger.get(config.id)!;
      expect(years).toHaveLength(YEARS);
      const profits = years.map((year) => year.revenue - year.costs);
      for (const year of years) {
        expect(Number.isFinite(year.revenue)).toBe(true);
        expect(year.deliveries).toBeGreaterThan(0);
      }
      const firstYearProfit = profits[0]!;
      const lastYearProfit = profits[YEARS - 1]!;
      expect(lastYearProfit).toBeGreaterThan(0);
      expect(lastYearProfit).toBeLessThan(Math.max(firstYearProfit * 3, 0) + 100_000);
      const maxYearlyProfit = Math.max(...profits);
      expect(maxYearlyProfit).toBeLessThan(500_000);
    }
  }, 30_000);

  test('rivals pay the same purchase, resale, running and delivery rules as the player', () => {
    const world = makeWorld();
    // A road tile at the depot entry makes the depot connected for the player purchase.
    world.roads[3 * world.mapSize + 4] = true;
    const company = createRivalCompany({ id: 2, name: 'North Haulage', startingCash: SETTINGS.startingMoney });

    const rivalBuy = buyRivalVehicle(
      company,
      { transport: 'truck', typeId: TRUCK_TYPE_ID, tile: { x: 4, y: 5 } },
      { registry: REGISTRY },
    );
    expect(rivalBuy.ok).toBe(true);
    if (!rivalBuy.ok) return;
    const playerBuy = buyVehicle(
      world,
      { transport: 'truck', typeId: TRUCK_TYPE_ID, depotId: 9001 },
      { registry: REGISTRY, fleetDepots: [] },
    );
    expect(playerBuy.ok).toBe(true);
    if (!playerBuy.ok) return;

    // Same purchase price and same unit list.
    const registryPrice = REGISTRY.byId.get(TRUCK_TYPE_ID)!.purchaseCost;
    expect(rivalBuy.cost).toBe(registryPrice);
    expect(playerBuy.cost).toBe(registryPrice);
    expect(rivalBuy.vehicle.units.map((unit) => unit.typeId)).toEqual([TRUCK_TYPE_ID]);
    expect(world.vehicles[0].units.map((unit) => unit.typeId)).toEqual([TRUCK_TYPE_ID]);
    expect(company.cash).toBe(SETTINGS.startingMoney - registryPrice);
    expect(world.money).toBe(SETTINGS.startingMoney - playerBuy.cost!);

    // Same daily running cost as the fleet stats rule.
    const expectedDaily = getRunningCostPerDay(REGISTRY.byId.get(TRUCK_TYPE_ID)!);
    const rivalDay = advanceRivalDay(company, { registry: REGISTRY });
    expect(rivalDay.ok).toBe(true);
    if (!rivalDay.ok) return;
    expect(rivalDay.totalCost).toBeCloseTo(expectedDaily, 10);
    expect(rivalDay.entries).toHaveLength(1);
    expect(rivalDay.entries[0]!.amount).toBeCloseTo(-expectedDaily, 10);

    // Same resale model (ECO-004) for the rival and the player vehicle.
    const rivalQuote = quoteVehicleResale(rivalBuy.vehicle, REGISTRY);
    const playerQuote = quoteVehicleResale(world.vehicles[0], REGISTRY);
    expect(rivalQuote.ok).toBe(true);
    expect(playerQuote.ok).toBe(true);
    if (!rivalQuote.ok || !playerQuote.ok) return;
    expect(rivalQuote.resale).toBe(playerQuote.resale);

    // Same delivery payment from the shared CRG-010 engine.
    const paymentInput = {
      cargoId: 'grain',
      amount: TRIP_AMOUNT,
      distanceTiles: 16,
      tripTicks: 80,
      vehicle: { transport: 'truck' as const, unitTypes: unitTypes(rivalBuy.vehicle) },
    };
    const expected = calculatePayment(paymentInput);
    expect(expected.suitable).toBe(true);
    const delivered = recordRivalDelivery(
      company,
      { vehicleId: rivalBuy.vehicle.id, ...paymentInput, ageTicks: 0 },
      { registry: REGISTRY },
    );
    expect(delivered.ok).toBe(true);
    if (!delivered.ok) return;
    expect(delivered.payment).toBe(expected.payment);
    expect(delivered.result).toEqual(expected);
    expect(delivered.ledgerEntry?.category).toBe('delivery');
    expect(delivered.ledgerEntry?.amount).toBe(expected.payment);
    expect(reconcileCash(company.ledger, SETTINGS.startingMoney, company.cash).balanced).toBe(true);
  });

  test('audit fails on an unfair cash bonus, purchase discount, running discount or delivery bonus', () => {
    const makeClean = () => {
      const company = createRivalCompany({ id: 2, name: 'North Haulage', startingCash: SETTINGS.startingMoney });
      const bought = buyRivalVehicle(
        company,
        { transport: 'truck', typeId: TRUCK_TYPE_ID, tile: { x: 4, y: 5 } },
        { registry: REGISTRY },
      );
      expect(bought.ok).toBe(true);
      if (!bought.ok) throw new Error('buy failed');
      const day = advanceRivalDay(company, { registry: REGISTRY });
      expect(day.ok).toBe(true);
      if (!day.ok) throw new Error('day failed');
      const payment = calculatePayment({
        cargoId: 'grain',
        amount: TRIP_AMOUNT,
        distanceTiles: 16,
        tripTicks: 80,
        vehicle: { transport: 'truck', unitTypes: unitTypes(bought.vehicle) },
      });
      expect(payment.suitable).toBe(true);
      const delivered = recordRivalDelivery(
        company,
        {
          vehicleId: bought.vehicle.id,
          cargoId: 'grain',
          amount: TRIP_AMOUNT,
          distanceTiles: 16,
          tripTicks: 80,
        },
        { registry: REGISTRY },
      );
      expect(delivered.ok).toBe(true);
      if (!delivered.ok) throw new Error('delivery failed');
      const expectedDelivery = new Map<number, number>([[delivered.ledgerEntry!.id, payment.payment]]);
      const expectedSales = new Map<number, number>();
      return { company, opening: SETTINGS.startingMoney, expectedDelivery, expectedSales, bought: bought.vehicle };
    };

    // Clean books give no errors.
    const clean = makeClean();
    expect(auditCompany(clean.company, clean.opening, clean.expectedDelivery, clean.expectedSales)).toEqual([]);

    // 1. Hidden cash bonus with no ledger entry.
    const bonus = makeClean();
    bonus.company.cash += 5_000;
    const bonusErrors = auditCompany(bonus.company, bonus.opening, bonus.expectedDelivery, bonus.expectedSales);
    expect(bonusErrors.length).toBeGreaterThan(0);
    expect(bonusErrors.join(' ')).toContain('does not reconcile');

    // 2. Rival pays less than the player price for a vehicle.
    const discount = makeClean();
    const purchase = discount.company.ledger.find((entry) => entry.category === 'vehicle_purchase')!;
    purchase.amount += 1_000;
    discount.company.cash += 1_000;
    const discountErrors = auditCompany(discount.company, discount.opening, discount.expectedDelivery, discount.expectedSales);
    expect(discountErrors.join(' ')).toContain('shared registry price');

    // 3. Rival pays less daily running cost than the shared fleet rule.
    const running = makeClean();
    const runningEntry = running.company.ledger.find((entry) => entry.category === 'running_cost')!;
    runningEntry.amount = -1;
    running.company.cash += Math.abs(runningEntry.amount) - 1;
    const runningErrors = auditCompany(running.company, running.opening, running.expectedDelivery, running.expectedSales);
    expect(runningErrors.join(' ')).toContain('shared fleet rule');

    // 4. Rival receives a delivery payment above the shared payment engine quote.
    const deliveryBonus = makeClean();
    const deliveryEntry = deliveryBonus.company.ledger.find((entry) => entry.category === 'delivery')!;
    deliveryEntry.amount += 500;
    deliveryBonus.company.cash += 500;
    const deliveryErrors = auditCompany(
      deliveryBonus.company,
      deliveryBonus.opening,
      deliveryBonus.expectedDelivery,
      deliveryBonus.expectedSales,
    );
    expect(deliveryErrors.join(' ')).toContain('shared payment engine');

    // 5. Rival receives a hidden delivery income with no payment quote at all.
    const hidden = makeClean();
    const nextId = hidden.company.nextId++;
    const fake = {
      id: nextId,
      day: hidden.company.day,
      category: 'delivery' as const,
      amount: 10_000,
      refId: hidden.bought.id,
    };
    hidden.company.ledger.push(fake);
    hidden.company.cash += fake.amount;
    const hiddenErrors = auditCompany(hidden.company, hidden.opening, hidden.expectedDelivery, hidden.expectedSales);
    expect(hiddenErrors.join(' ')).toContain('hidden bonus');

    // 6. Rival truck stops are underpaid against the shared station cost and have no
    // real world stop record.
    const cheapStop = makeClean();
    const stopEntryId = cheapStop.company.nextId++;
    cheapStop.company.ledger.push({
      id: stopEntryId,
      day: cheapStop.company.day,
      category: 'station_build',
      amount: -1,
      refId: 777,
      note: 'Built rival truck stop',
    });
    cheapStop.company.cash -= 1;
    const stopErrors = auditCompany(
      cheapStop.company,
      cheapStop.opening,
      cheapStop.expectedDelivery,
      cheapStop.expectedSales,
      makeWorld(),
    );
    expect(stopErrors.join(' ')).toContain('shared station cost');
    expect(stopErrors.join(' ')).toContain('no real world stop');

    // 7. A route order that points at a stop with no world record.
    const missing = makeClean();
    const ghostRoute = addRivalRoute(missing.company, {
      name: 'Ghost line',
      transport: 'truck',
      orders: [
        { stopId: 4242, tile: { x: 2, y: 2 }, load: 'load', cargoId: 'grain' },
        { stopId: 4243, tile: { x: 2, y: 8 }, load: 'noLoad' },
      ],
    });
    expect(ghostRoute.ok).toBe(true);
    const missingErrors = auditCompany(
      missing.company,
      missing.opening,
      missing.expectedDelivery,
      missing.expectedSales,
      makeWorld(),
    );
    expect(missingErrors.join(' ')).toContain('missing stop');
  });
});
