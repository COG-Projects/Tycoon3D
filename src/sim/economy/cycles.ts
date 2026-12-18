// ECO-008 economic cycles. Plain TypeScript, no Three.js and no DOM/UI coupling.
//
// Demand and prices move through a deterministic cycle keyed by game day. The cycle is a sine
// wave over ECONOMIC_CYCLE_PERIOD_DAYS: the upper third is a boom, the lower third is a
// downturn, and everything else is normal. Multipliers are pure functions of the day, so reports,
// contracts and cargo payments stay reproducible and rivals see the same market.

export const ECONOMIC_CYCLE_PERIOD_DAYS = 365;
export const ECONOMIC_CYCLE_MIN_PERIOD_DAYS = 1;

export type EconomicCyclePhase = 'boom' | 'normal' | 'downturn';

export interface EconomicCycle {
  day: number;
  dayInCycle: number;
  periodDays: number;
  // -1..1 position on the cycle wave.
  wave: number;
  phase: EconomicCyclePhase;
  demandMultiplier: number;
  priceMultiplier: number;
}

export interface EconomicCycleMultipliers {
  demand: number;
  price: number;
}

export const ECONOMIC_CYCLE_MULTIPLIERS: Readonly<Record<EconomicCyclePhase, EconomicCycleMultipliers>> = {
  boom: { demand: 1.25, price: 1.15 },
  normal: { demand: 1.0, price: 1.0 },
  downturn: { demand: 0.75, price: 0.9 },
};

export const ECONOMIC_CYCLE_THRESHOLDS = Object.freeze({
  boom: 0.5,
  downturn: -0.5,
});

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function roundMoney(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function roundUnits(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.round(value));
}

// Wave position for a day. Deterministic for every integer day.
export function economicCycleWave(day: number, periodDays: number = ECONOMIC_CYCLE_PERIOD_DAYS): number {
  if (!isPositiveInteger(periodDays)) {
    throw new Error('Economic cycle period must be a positive integer.');
  }
  const safeDay = Number.isFinite(day) ? Math.trunc(day) : 0;
  const angle = (2 * Math.PI * safeDay) / periodDays;
  // Round to 12 decimals to keep phase boundaries stable across platforms.
  return Math.round(Math.sin(angle) * 1e12) / 1e12;
}

export function economicCyclePhase(
  day: number,
  periodDays: number = ECONOMIC_CYCLE_PERIOD_DAYS,
): EconomicCyclePhase {
  const wave = economicCycleWave(day, periodDays);
  if (wave >= ECONOMIC_CYCLE_THRESHOLDS.boom) return 'boom';
  if (wave <= ECONOMIC_CYCLE_THRESHOLDS.downturn) return 'downturn';
  return 'normal';
}

export function economicCycleMultipliers(phase: EconomicCyclePhase): EconomicCycleMultipliers {
  if (phase !== 'boom' && phase !== 'normal' && phase !== 'downturn') {
    throw new Error(`Unknown economic cycle phase: ${String(phase)}.`);
  }
  const multipliers = ECONOMIC_CYCLE_MULTIPLIERS[phase];
  return { demand: multipliers.demand, price: multipliers.price };
}

export function economicCycle(
  day: number,
  periodDays: number = ECONOMIC_CYCLE_PERIOD_DAYS,
): EconomicCycle {
  if (!isPositiveInteger(periodDays) && periodDays !== undefined) {
    throw new Error('Economic cycle period must be a positive integer.');
  }
  const safePeriod = isPositiveInteger(periodDays) ? periodDays : ECONOMIC_CYCLE_PERIOD_DAYS;
  const safeDay = Number.isFinite(day) ? Math.trunc(day) : 0;
  const wave = economicCycleWave(safeDay, safePeriod);
  const phase = economicCyclePhase(safeDay, safePeriod);
  const multipliers = economicCycleMultipliers(phase);
  return {
    day: safeDay,
    dayInCycle: ((safeDay % safePeriod) + safePeriod) % safePeriod,
    periodDays: safePeriod,
    wave,
    phase,
    demandMultiplier: multipliers.demand,
    priceMultiplier: multipliers.price,
  };
}

// Apply the cycle to a base demand figure. Demand never goes below zero.
export function cycleDemand(baseDemand: number, day: number, periodDays?: number): number {
  const base = finiteNumber(baseDemand);
  if (base < 0) throw new Error('Base demand must be a non-negative number.');
  const cycle = economicCycle(day, periodDays);
  return roundUnits(base * cycle.demandMultiplier);
}

// Apply the cycle to a base price or payment. Prices stay non-negative.
export function cyclePrice(basePrice: number, day: number, periodDays?: number): number {
  const base = finiteNumber(basePrice);
  if (base < 0) throw new Error('Base price must be a non-negative number.');
  const cycle = economicCycle(day, periodDays);
  return roundMoney(base * cycle.priceMultiplier);
}

// Cargo payments use the price multiplier so booms raise revenue and downturns lower it.
export function cycleCargoPayment(basePayment: number, day: number, periodDays?: number): number {
  return cyclePrice(basePayment, day, periodDays);
}

// Demand and price move together, so a boom can still be profitable when costs are fixed.
export function cycleProfitability(
  baseRevenue: number,
  baseCost: number,
  day: number,
  periodDays?: number,
): { revenue: number; cost: number; profit: number; profitable: boolean } {
  const revenue = cyclePrice(baseRevenue, day, periodDays);
  const cost = cyclePrice(baseCost, day, periodDays);
  const profit = roundMoney(revenue - cost);
  return { revenue, cost, profit, profitable: profit > 0 };
}

// A small deterministic series for reports or tests.
export function economicCycleSeries(
  fromDay: number,
  toDay: number,
  periodDays: number = ECONOMIC_CYCLE_PERIOD_DAYS,
): EconomicCycle[] {
  if (!isPositiveInteger(periodDays)) {
    throw new Error('Economic cycle period must be a positive integer.');
  }
  if (!Number.isFinite(fromDay) || !Number.isFinite(toDay)) {
    throw new Error('Economic cycle range days must be finite numbers.');
  }
  const start = Math.trunc(fromDay);
  const end = Math.trunc(toDay);
  if (start > end) throw new Error('Economic cycle fromDay must not be after toDay.');
  const series: EconomicCycle[] = [];
  for (let day = start; day <= end; day++) {
    series.push(economicCycle(day, periodDays));
  }
  return series;
}
