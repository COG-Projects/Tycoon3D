import { describe, expect, test } from 'bun:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BALANCE_DAYS,
  BALANCE_DEFAULTS,
  BALANCE_INFRASTRUCTURE,
  BALANCE_LANES,
  BALANCE_YEARS,
  CHAIN_LINK_DISTANCE,
  REFERENCE_BOAT_TYPE,
  REFERENCE_PLANE_TYPE,
  buildCatalogChainInputs,
  findBalanceFailures,
  formatBalanceReport,
  main,
  measureChain,
  measureLane,
  measureRoute,
  parseBalanceArgs,
  resolveBalanceOptions,
  runBalance,
  simulateFiveYearCash,
  type RouteSpec,
} from '../../scripts/balance';
import { INDUSTRY_CHAINS } from '../../src/data/industries/catalog';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { VEHICLE_TRANSPORTS, type VehicleType } from '../../src/data/vehicles/types';
import { calculatePayment, type PaymentVehicle } from '../../src/sim/cargo/payments';
import { isBoatVehicleType, isPlaneVehicleType } from '../../src/data/vehicles/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SMALL_TRUCK = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck')!;

function paymentVehicleFor(units: readonly VehicleType[]): PaymentVehicle {
  return { transport: units[0]!.transport, unitTypes: units };
}

describe('QA-005 balance harness', () => {
  test('default run measures route payback, chain profit and cash over 5 years', () => {
    const result = runBalance();
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.years).toBe(BALANCE_YEARS);
    expect(result.days).toBe(1825);
    expect(result.startingCash).toBe(SETTINGS.startingMoney);
    expect(result.chains.length).toBe(8);
    expect(result.lanes.length).toBe(4);
    expect([...result.modeCoverage].sort()).toEqual([...VEHICLE_TRANSPORTS].sort());
    expect([...new Set(result.modeCoverage)]).toEqual(['truck', 'train', 'plane', 'boat']);

    for (const lane of result.lanes) {
      expect(lane.rows.length).toBe(lane.eligible.length);
      expect(lane.winner).toBe(lane.expectedWinner);
      expect(lane.targetPassed).toBe(true);
      expect(lane.targetIssues).toEqual([]);
      const winnerRow = lane.rows.find((row) => row.mode === lane.winner)!;
      expect(winnerRow.paybackMinutes).not.toBeNull();
      expect(winnerRow.paybackMinutes!).toBeGreaterThanOrEqual(5);
      expect(winnerRow.paybackMinutes!).toBeLessThanOrEqual(15);
      expect(winnerRow.paybackWindow).toBe('within');
      for (const row of lane.rows) {
        expect(row.totalRevenue).toBeCloseTo(row.revenuePerDay * BALANCE_DAYS, 6);
        expect(row.totalRunningCost).toBeCloseTo(row.runningCostPerDay * BALANCE_DAYS, 6);
        expect(row.profit5Years).toBeCloseTo(
          row.totalRevenue - row.totalRunningCost - row.upfrontCost,
          6,
        );
        expect(row.cashAfter5Years).toBeCloseTo(result.startingCash + row.profit5Years, 6);
        expect(row.yearlyCash.length).toBe(5);
        expect(row.yearlyCash[4]).toBeCloseTo(row.cashAfter5Years, 6);
        expect(row.minCash).toBeCloseTo(Math.min(result.startingCash - row.upfrontCost, row.cashAfter5Years), 6);
        expect(row.cashTrap).toBe(row.minCash < 0);
        expect(row.profitable).toBe(row.profit5Years > 0);
      }
    }

    for (const chain of result.chains) {
      expect(chain.links.length).toBeGreaterThan(0);
      expect(chain.profitable).toBe(true);
      expect(chain.cashTrap).toBe(false);
      expect(chain.profit5Years).toBeGreaterThan(0);
      expect(chain.cashAfter5Years).toBeGreaterThan(result.startingCash);
      expect(chain.minCash).toBeGreaterThan(0);
      expect(chain.yearlyCash.length).toBe(5);
      expect(chain.yearlyCash[4]).toBeCloseTo(chain.cashAfter5Years, 6);
      const linkProfit = chain.links.reduce((sum, link) => sum + link.route.profit5Years, 0);
      const linkUpfront = chain.links.reduce((sum, link) => sum + link.route.upfrontCost, 0);
      const linkRevenue = chain.links.reduce((sum, link) => sum + link.route.totalRevenue, 0);
      const linkRunning = chain.links.reduce((sum, link) => sum + link.route.totalRunningCost, 0);
      expect(chain.minCash).toBeGreaterThan(0);
      expect(chain.profit5Years).toBeCloseTo(linkRevenue - linkRunning - linkUpfront, 6);
      expect(chain.upfrontCost).toBeCloseTo(linkUpfront, 6);
      expect(linkProfit).toBeCloseTo(
        chain.links.reduce((sum, link) => sum + link.route.profit5Years, 0),
        6,
      );
    }
  });

  test('route lanes cover all four modes and match section 11 mode split targets', () => {
    const result = runBalance();
    const winnerByLane = Object.fromEntries(result.lanes.map((lane) => [lane.id, lane.winner]));
    expect(winnerByLane).toEqual({
      short_haul: 'truck',
      long_rail_bulk: 'train',
      long_water_bulk: 'boat',
      long_air_urgent: 'plane',
    });
    expect(new Set(Object.values(winnerByLane)).size).toBe(4);

    const short = result.lanes.find((lane) => lane.id === 'short_haul')!;
    expect(short.rows.map((row) => row.mode).sort()).toEqual(['boat', 'plane', 'train', 'truck']);
    const truck = short.rows.find((row) => row.mode === 'truck')!;
    for (const other of short.rows.filter((row) => row.mode !== 'truck')) {
      expect(truck.profit5Years).toBeGreaterThan(other.profit5Years);
    }
    const plane = short.rows.find((row) => row.mode === 'plane')!;
    expect(plane.profitable).toBe(false);
    expect(plane.profit5Years).toBeLessThan(0);

    const rail = result.lanes.find((lane) => lane.id === 'long_rail_bulk')!;
    const train = rail.rows.find((row) => row.mode === 'train')!;
    expect(train.payloadUnits).toBeGreaterThanOrEqual(100);
    expect(train.profit5Years).toBeGreaterThan(rail.rows.find((row) => row.mode === 'truck')!.profit5Years);

    const water = result.lanes.find((lane) => lane.id === 'long_water_bulk')!;
    expect(water.rows.find((row) => row.mode === 'boat')!.profit5Years).toBeGreaterThan(
      water.rows.find((row) => row.mode === 'truck')!.profit5Years,
    );

    const air = result.lanes.find((lane) => lane.id === 'long_air_urgent')!;
    expect(air.rows.find((row) => row.mode === 'plane')!.paybackMinutes!).toBeLessThan(
      air.rows.find((row) => row.mode === 'truck')!.paybackMinutes!,
    );
    expect(air.rows.find((row) => row.mode === 'plane')!.profit5Years).toBeGreaterThan(
      air.rows.find((row) => row.mode === 'truck')!.profit5Years,
    );
    expect(isBoatVehicleType(REFERENCE_BOAT_TYPE)).toBe(true);
    expect(isPlaneVehicleType(REFERENCE_PLANE_TYPE)).toBe(true);
  });

  test('route measurement matches live payment, infrastructure and payback formulas', () => {
    const result = runBalance();
    const short = result.lanes.find((lane) => lane.id === 'short_haul')!;
    const truck = short.rows.find((row) => row.mode === 'truck')!;
    expect(truck.mode).toBe('truck');
    expect(truck.cargoId).toBe('grain');
    expect(truck.distanceTiles).toBe(18);
    expect(truck.supplyPerDay).toBe(1.5);
    expect(truck.purchaseCost).toBe(SMALL_TRUCK.purchaseCost);
    expect(truck.upfrontCost).toBe(
      SMALL_TRUCK.purchaseCost + 18 * BALANCE_INFRASTRUCTURE.truck.perTile + 2 * BALANCE_INFRASTRUCTURE.truck.perStop,
    );

    const units = [SMALL_TRUCK];
    const paymentVehicle = paymentVehicleFor(units);
    const speed = 2.2;
    const roundTrip = 18 / speed + (2 * SETTINGS.stationDwellTicks) / SETTINGS.ticksPerDay;
    expect(truck.roundTripDays).toBeCloseTo(roundTrip, 6);
    expect(truck.payloadUnits).toBe(10);
    expect(truck.tripsPerDay).toBeCloseTo(1 / roundTrip, 6);
    const tripTicks = Math.round((18 / speed) * SETTINGS.ticksPerSecond);
    const expectedPayment = calculatePayment({
      cargoId: 'grain',
      amount: 10,
      distanceTiles: 18,
      tripTicks,
      ageTicks: tripTicks,
      vehicle: paymentVehicle,
    }).payment;
    expect(truck.paymentPerTrip).toBe(expectedPayment);
    expect(truck.revenuePerDay).toBeCloseTo(expectedPayment / roundTrip, 6);
    expect(truck.dailyProfit).toBeCloseTo(truck.revenuePerDay - truck.runningCostPerDay, 6);
    expect(truck.paybackDays).toBeCloseTo(truck.upfrontCost / truck.dailyProfit, 6);
    expect(truck.paybackMinutes).toBeCloseTo((truck.upfrontCost / truck.dailyProfit) / 30, 6);
    expect(truck.paybackWindow).toBe('within');
  });

  test('catalog chains use recipe flow and report 5-year profit and cash', () => {
    const inputs = buildCatalogChainInputs();
    expect(inputs.length).toBe(INDUSTRY_CHAINS.length);
    expect(inputs.map((chain) => chain.id)).toEqual(INDUSTRY_CHAINS.map((chain) => chain.id));
    const result = runBalance();
    expect(result.chains.map((chain) => chain.id)).toEqual(INDUSTRY_CHAINS.map((chain) => chain.id));
    for (const [index, chain] of result.chains.entries()) {
      const input = inputs[index]!;
      const spec = INDUSTRY_CHAINS[index]!;
      expect(chain.name).toBe(spec.name);
      expect(chain.links.length).toBe(spec.links.length);
      for (const [linkIndex, link] of chain.links.entries()) {
        const catalogLink = spec.links[linkIndex]!;
        expect(link.from).toBe(catalogLink.from);
        expect(link.to).toBe(catalogLink.to);
        expect(link.route.cargoId).toBe(catalogLink.cargoId);
        expect(link.route.distanceTiles).toBe(CHAIN_LINK_DISTANCE);
        expect(link.route.mode).toBe('truck');
        expect(link.sourceRatePerDay).toBeGreaterThan(0);
        expect(link.buyerDemandPerDay).toBeGreaterThan(0);
        expect(input.links[linkIndex]!.supplyPerDay).toBeCloseTo(
          Math.min(link.sourceRatePerDay, link.buyerDemandPerDay),
          6,
        );
        expect(link.route.supplyPerDay).toBeCloseTo(input.links[linkIndex]!.supplyPerDay, 6);
        expect(link.flowUnitsPerDay).toBeGreaterThan(0);
      }
    }
    // Recipe throughput checks from the industry catalog: post office is 1.5 mail + 1.5 parcels/day,
    // and the refinery produces 0.75 fuel + 0.75 chemicals/day.
    const food = result.chains.find((chain) => chain.id === 'food')!;
    // Farm grows 1.5 grain/day but the mill only takes 1.4/day, so the link flow is 1.4.
    expect(food.links[0]!.sourceRatePerDay).toBeCloseTo(1.5, 6);
    expect(food.links[0]!.buyerDemandPerDay).toBeCloseTo(1.4, 6);
    expect(food.links[0]!.route.supplyPerDay).toBeCloseTo(1.4, 6);
    const mail = result.chains.find((chain) => chain.id === 'mail')!;
    expect(mail.links.map((link) => link.route.cargoId).sort()).toEqual(['mail', 'parcels']);
    expect(mail.links.every((link) => Math.abs(link.route.supplyPerDay - 1.5) < 1e-9)).toBe(true);
    const medicine = result.chains.find((chain) => chain.id === 'medicine')!;
    expect(medicine.links[1]!.route.cargoId).toBe('medicine');
    expect(medicine.links[1]!.route.supplyPerDay).toBeCloseTo(0.75, 6);
  });

  test('reports unprofitable chains and cash traps', () => {
    const base = runBalance();
    const deadSpec: RouteSpec = {
      id: 'dead_link',
      transport: 'truck',
      units: [SMALL_TRUCK],
      cargoId: 'coal',
      distanceTiles: 5,
      supplyPerDay: 0,
    };
    const deadChain = measureChain({ id: 'dead_chain', name: 'Dead chain', links: [deadSpec] });
    expect(deadChain.dailyProfit).toBeLessThan(0);
    expect(deadChain.profitable).toBe(false);
    expect(deadChain.cashTrap).toBe(false);
    expect(deadChain.minCash).toBeGreaterThan(0);
    const deadFailures = findBalanceFailures([deadChain], base.lanes);
    expect(deadFailures.some((failure) => failure.startsWith('unprofitable chain dead_chain'))).toBe(true);
    expect(deadFailures.some((failure) => failure.startsWith('cash trap'))).toBe(false);

    const goodLink: RouteSpec = {
      id: 'good_link',
      transport: 'truck',
      units: [SMALL_TRUCK],
      cargoId: 'grain',
      distanceTiles: 18,
      supplyPerDay: 1.5,
    };
    const trappedChain = measureChain(
      { id: 'trap_chain', name: 'Trap chain', links: [goodLink] },
      1_000,
    );
    expect(trappedChain.dailyProfit).toBeGreaterThan(0);
    expect(trappedChain.profitable).toBe(true);
    expect(trappedChain.cashTrap).toBe(true);
    expect(trappedChain.minCash).toBeLessThan(0);
    const trapFailures = findBalanceFailures([trappedChain], base.lanes);
    expect(trapFailures.some((failure) => failure.startsWith('cash trap in chain trap_chain'))).toBe(true);

    const lowCashResult = runBalance({ startingCash: 500 });
    expect(lowCashResult.ok).toBe(false);
    expect(lowCashResult.failures.some((failure) => failure.includes('cash trap in chain'))).toBe(true);
  });

  test('reports lane target misses and missing mode coverage', () => {
    const base = runBalance();
    const badSpec = { ...BALANCE_LANES[0]!, expectedWinner: 'plane' as const };
    const badLane = measureLane(badSpec);
    expect(badLane.winner).toBe('truck');
    expect(badLane.targetPassed).toBe(false);
    expect(badLane.targetIssues.join(' ')).toContain('expected plane to win, got truck');
    const failures = findBalanceFailures(base.chains, [badLane]);
    expect(failures.some((failure) => failure.includes('lane short_haul target missed'))).toBe(true);
    expect(failures.some((failure) => failure.includes('mode coverage missing'))).toBe(true);

    const healthyFailures = findBalanceFailures(base.chains, base.lanes);
    expect(healthyFailures).toEqual([]);
  });

  test('cash simulation is deterministic and tracks yearly snapshots', () => {
    const a = simulateFiveYearCash(50_000, 7_000, 47.6, 2);
    const b = simulateFiveYearCash(50_000, 7_000, 47.6, 2);
    expect(a).toEqual(b);
    expect(a.yearlyCash.length).toBe(5);
    expect(a.yearlyCash[0]).toBeCloseTo(43_000 + 45.6 * 365, 6);
    expect(a.yearlyCash[4]).toBeCloseTo(43_000 + 45.6 * 1825, 6);
    expect(a.cashAfter5Years).toBeCloseTo(a.yearlyCash[4]!, 6);
    expect(a.minCash).toBeCloseTo(43_000, 6);
    expect(a.profitable).toBe(true);
    expect(a.cashTrap).toBe(false);
    const bad = simulateFiveYearCash(1_000, 5_000, 10, 20);
    expect(bad.cashTrap).toBe(true);
    expect(bad.profitable).toBe(false);
    expect(bad.minCash).toBeLessThan(0);
  });

  test('format, argument parsing and help cover the terminal interface', () => {
    expect(resolveBalanceOptions()).toEqual(BALANCE_DEFAULTS);
    expect(resolveBalanceOptions({ startingCash: 12_345 })).toEqual({ startingCash: 12_345 });
    expect(parseBalanceArgs([])).toEqual(BALANCE_DEFAULTS);
    expect(parseBalanceArgs(['--starting-cash', '7500'])).toEqual({ startingCash: 7_500 });
    expect(() => parseBalanceArgs(['--starting-cash', 'abc'])).toThrow('non-negative number');
    expect(() => parseBalanceArgs(['--starting-cash', '-5'])).toThrow('non-negative number');
    expect(() => parseBalanceArgs(['--starting-cash'])).toThrow('needs a value');
    expect(() => parseBalanceArgs(['--bogus'])).toThrow('Unknown option');
    expect(() => resolveBalanceOptions({ startingCash: -1 })).toThrow('zero or more');

    const result = runBalance();
    const report = formatBalanceReport(result);
    for (const label of [
      'Balance harness',
      'Route lanes',
      'route payback',
      'Industry chains',
      '5y chain profit',
      '5y cash',
      'Mode coverage: truck, train, plane, boat',
      'Failures: none',
      ...BALANCE_LANES.map((lane) => lane.id),
      ...result.chains.map((chain) => chain.id),
    ]) {
      expect(report).toContain(label);
    }
    expect(main(['--help'])).toBe(0);
    expect(main(['--bogus'])).toBe(1);
  });

  test('harness runs headless from the CLI with exit code 0', () => {
    const run = Bun.spawnSync(['bun', 'scripts/balance.ts'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stdout = run.stdout.toString();
    expect(run.exitCode).toBe(0);
    expect(run.stderr.toString()).toBe('');
    for (const label of [
      'Balance harness (5-year horizon, 1825 game days',
      'Route lanes',
      'short_haul',
      'long_rail_bulk',
      'long_water_bulk',
      'long_air_urgent',
      'route payback',
      'Industry chains',
      '5y chain profit',
      '5y cash',
      'Mode coverage: truck, train, plane, boat',
      'Failures: none',
    ]) {
      expect(stdout).toContain(label);
    }
    expect(stdout).not.toContain('window');
    const help = Bun.spawnSync(['bun', 'scripts/balance.ts', '--help'], {
      cwd: ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('Usage: bun scripts/balance.ts');
  });
});
