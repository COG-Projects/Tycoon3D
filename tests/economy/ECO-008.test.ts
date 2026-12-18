import { describe, expect, test } from 'bun:test';
import {
  ECONOMIC_CYCLE_MULTIPLIERS,
  ECONOMIC_CYCLE_PERIOD_DAYS,
  cycleDemand,
  cycleCargoPayment,
  cyclePrice,
  cycleProfitability,
  economicCycle,
  economicCyclePhase,
  economicCycleSeries,
  economicCycleWave,
} from '../../src/sim/economy/cycles';

describe('ECO-008 economic cycles', () => {
  test('cycles through boom, normal and downturn deterministically', () => {
    const period = 12;
    // Wave is sine over the period.
    expect(economicCycleWave(0, period)).toBe(0);
    expect(economicCycleWave(3, period)).toBe(1);
    expect(economicCycleWave(9, period)).toBe(-1);
    expect(economicCycle(0, period).phase).toBe('normal');
    expect(economicCycle(3, period).phase).toBe('boom');
    expect(economicCycle(9, period).phase).toBe('downturn');
    expect(economicCycle(3, period).demandMultiplier).toBe(ECONOMIC_CYCLE_MULTIPLIERS.boom.demand);
    expect(economicCycle(3, period).priceMultiplier).toBe(ECONOMIC_CYCLE_MULTIPLIERS.boom.price);
    expect(economicCycle(9, period).demandMultiplier).toBe(ECONOMIC_CYCLE_MULTIPLIERS.downturn.demand);
    expect(economicCycle(9, period).priceMultiplier).toBe(ECONOMIC_CYCLE_MULTIPLIERS.downturn.price);

    // Day-in-cycle wraps around the period.
    expect(economicCycle(12, period).dayInCycle).toBe(0);
    expect(economicCycle(15, period).dayInCycle).toBe(3);
    expect(economicCycle(-3, period).dayInCycle).toBe(9);

    // Determinism: same day gives the same cycle.
    expect(economicCycle(42, 365)).toEqual(economicCycle(42, 365));
    expect(economicCyclePhase(42, 365)).toBe(economicCycle(42, 365).phase);

    // Default period is one year.
    expect(economicCycle(0).periodDays).toBe(ECONOMIC_CYCLE_PERIOD_DAYS);
    const phases = new Set(economicCycleSeries(0, ECONOMIC_CYCLE_PERIOD_DAYS - 1).map((c) => c.phase));
    expect(phases.has('boom')).toBe(true);
    expect(phases.has('normal')).toBe(true);
    expect(phases.has('downturn')).toBe(true);

    // Boom/normal/downturn all occur over a year.
    const counts = economicCycleSeries(0, ECONOMIC_CYCLE_PERIOD_DAYS - 1).reduce(
      (acc, cycle) => {
        acc[cycle.phase]++;
        return acc;
      },
      { boom: 0, normal: 0, downturn: 0 } as Record<string, number>,
    );
    expect(counts.boom).toBeGreaterThan(0);
    expect(counts.normal).toBeGreaterThan(0);
    expect(counts.downturn).toBeGreaterThan(0);
  });

  test('applies demand and price multipliers to cargo economics', () => {
    const period = 12;
    // Boom raises both demand and price.
    expect(cycleDemand(100, 3, period)).toBe(125);
    expect(cyclePrice(100, 3, period)).toBe(115);
    // Downturn lowers both.
    expect(cycleDemand(100, 9, period)).toBe(75);
    expect(cyclePrice(100, 9, period)).toBe(90);
    // Normal leaves them unchanged.
    expect(cycleDemand(100, 0, period)).toBe(100);
    expect(cyclePrice(100, 0, period)).toBe(100);

    // Demand rounds to whole units and never goes negative.
    expect(cycleDemand(1, 9, period)).toBe(1); // 0.75 rounds to 1
    expect(cycleDemand(0, 3, period)).toBe(0);

    // Price rounds to cents.
    expect(cyclePrice(10, 3, period)).toBe(11.5);
    expect(cyclePrice(0, 9, period)).toBe(0);

    // Cargo payment uses the price multiplier.
    expect(cycleCargoPayment(200, 3, period)).toBe(230);
    expect(cycleCargoPayment(200, 9, period)).toBe(180);

    // Profitability tracks the cycle.
    const boom = cycleProfitability(100, 60, 3, period);
    expect(boom.revenue).toBe(115);
    expect(boom.cost).toBe(69);
    expect(boom.profit).toBe(46);
    expect(boom.profitable).toBe(true);

    const downturn = cycleProfitability(100, 95, 9, period);
    expect(downturn.revenue).toBe(90);
    expect(downturn.cost).toBe(85.5);
    expect(downturn.profit).toBe(4.5);
    expect(downturn.profitable).toBe(true);

    // A downturn can turn a thin margin into a loss.
    const loss = cycleProfitability(100, 105, 9, period);
    expect(loss.profit).toBeLessThan(0);
    expect(loss.profitable).toBe(false);
  });

  test('validates input and supports series ranges', () => {
    expect(() => economicCycle(1, 0)).toThrow('Economic cycle period must be a positive integer.');
    expect(() => economicCycle(1, 1.5)).toThrow('Economic cycle period must be a positive integer.');
    expect(() => cycleDemand(-1, 0)).toThrow('Base demand must be a non-negative number.');
    expect(() => cyclePrice(-1, 0)).toThrow('Base price must be a non-negative number.');
    expect(() => economicCycleSeries(2, 1)).toThrow('fromDay must not be after toDay.');
    expect(() => economicCycleSeries(0, 1, 0)).toThrow('Economic cycle period must be a positive integer.');
    expect(() => economicCycleSeries(Number.NaN, 1)).toThrow('Economic cycle range days must be finite numbers.');

    const series = economicCycleSeries(0, 2, 12);
    expect(series.map((c) => c.day)).toEqual([0, 1, 2]);
    expect(series[0]).toEqual(economicCycle(0, 12));
    // Negative days wrap through dayInCycle but keep the wave periodic.
    expect(economicCycle(-12, 12).dayInCycle).toBe(0);
    expect(economicCycle(-12, 12).wave).toBe(economicCycle(0, 12).wave);
  });
});
