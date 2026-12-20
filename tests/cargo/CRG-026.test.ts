import { describe, expect, test } from 'bun:test';
import { CARGO_AGE_PROFILES } from '../../src/data/cargo/catalog';
import { CARGO_CLASS_PAY_MULTIPLIERS, ECONOMY } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { cargoValueFactor, freshTicksFor, spoilTicksFor } from '../../src/sim/cargo/lots';
import { calculatePayment } from '../../src/sim/cargo/payments';
import { getSimCargo } from '../../src/sim/cargo/types';

const smallTruck = STAGE1_VEHICLE_TYPES.find((vehicle) => vehicle.id === 'small_truck')!;
const truckVehicle = {
  transport: 'truck' as const,
  unitTypes: [smallTruck],
};

function paymentFor(cargoId: string, ageTicks: number, tripTicks: number, distanceTiles: number) {
  return calculatePayment({
    cargoId,
    amount: 10,
    distanceTiles,
    tripTicks,
    ageTicks,
    vehicle: truckVehicle,
  });
}

describe('CRG-026 perishable decay and late-delivery retune', () => {
  test('bread and milk profiles match the new freshness and spoil rules', () => {
    expect(CARGO_AGE_PROFILES.bread).toEqual({ freshDays: 4, decayPerDay: 0.1, spoilDays: 14 });
    expect(CARGO_AGE_PROFILES.milk).toEqual({ freshDays: 3, decayPerDay: 0.1, spoilDays: 13 });
    expect(freshTicksFor('bread')).toBe(80);
    expect(spoilTicksFor('bread')).toBe(280);
    expect(freshTicksFor('milk')).toBe(60);
    expect(spoilTicksFor('milk')).toBe(260);

    for (const cargoId of ['bread', 'milk'] as const) {
      const profile = CARGO_AGE_PROFILES[cargoId];
      // The card requires freshDays + 1/decayPerDay <= spoilDays.
      expect(profile.freshDays + 1 / profile.decayPerDay).toBeLessThanOrEqual(profile.spoilDays);
      expect(cargoValueFactor(cargoId, 0)).toBe(1);
      expect(cargoValueFactor(cargoId, spoilTicksFor(cargoId) - 1)).toBeGreaterThan(0);
      expect(cargoValueFactor(cargoId, spoilTicksFor(cargoId))).toBe(0);
    }

    // Non-perishable and non-targeted perishable profiles stay unchanged.
    expect(CARGO_AGE_PROFILES.dry).toEqual({ freshDays: 30, decayPerDay: 0.01, spoilDays: 130 });
    expect(CARGO_AGE_PROFILES.post).toEqual({ freshDays: 5, decayPerDay: 0.05, spoilDays: 25 });
    expect(CARGO_AGE_PROFILES.medicine).toEqual({ freshDays: 10, decayPerDay: 0.1, spoilDays: 20 });
  });

  test('a typical 18-tile small-truck run keeps most cargo value', () => {
    const typicalTripTicks = Math.round((18 / 2.2) * SETTINGS.ticksPerSecond);
    expect(typicalTripTicks).toBe(82);

    for (const cargoId of ['milk', 'bread'] as const) {
      const factor = cargoValueFactor(cargoId, typicalTripTicks);
      expect(factor).toBeGreaterThan(0.85);
      expect(factor).toBeLessThanOrEqual(1);

      // Balance evidence: before CRG-026 this run gave 0.225 for milk and 0.58 for bread.
      if (cargoId === 'milk') expect(factor).toBeCloseTo(0.89, 10);
      if (cargoId === 'bread') expect(factor).toBeCloseTo(0.99, 10);

      // The same run plus hub dwell still keeps a clear majority of value.
      const withDwell = cargoValueFactor(cargoId, typicalTripTicks + 4);
      expect(withDwell).toBeGreaterThan(0.85);

      const freshPayment = paymentFor(cargoId, 0, typicalTripTicks, 18);
      const agedPayment = paymentFor(cargoId, typicalTripTicks, typicalTripTicks, 18);
      expect(agedPayment.payment).toBeGreaterThan(freshPayment.payment * 0.85);
      expect(agedPayment.payment).toBeLessThan(freshPayment.payment);
    }

    // Milk is the most fragile shipped cargo on this run, but still arrives with value.
    expect(cargoValueFactor('milk', typicalTripTicks)).toBeLessThan(
      cargoValueFactor('bread', typicalTripTicks),
    );
  });

  test('late-delivery time factor falls steadily to the 0.5 floor at 200% extra time', () => {
    expect(ECONOMY.timeFactorMax).toBe(1.2);
    expect(ECONOMY.timeFactorDrop).toBe(0.35);
    expect(ECONOMY.timeFactorMin).toBe(0.5);
    expect(ECONOMY.timeFactorMin).toBeGreaterThanOrEqual(0.4);
    expect(ECONOMY.timeFactorMin).toBeLessThanOrEqual(0.5);

    // Balance evidence (before CRG-026 -> after): 100% late 0.80 -> 0.85,
    // 200% late 0.80 -> 0.50 and 300% late 0.80 -> 0.50.
    // 22 tiles at 2.2 tiles/s gives an ideal trip of 100 ticks.
    const idealTicks = 100;
    const cases = [
      { lateness: 0, factor: 1.2 },
      { lateness: 0.5, factor: 1.025 },
      { lateness: 1, factor: 0.85 },
      { lateness: 1.5, factor: 0.675 },
      { lateness: 2, factor: 0.5 },
      { lateness: 3, factor: 0.5 },
    ];
    let previousFactor = Number.POSITIVE_INFINITY;
    for (const item of cases) {
      const result = paymentFor('flour', 0, Math.round(idealTicks * (1 + item.lateness)), 22);
      expect(result.lateness).toBeCloseTo(item.lateness, 6);
      expect(result.timeFactor).toBeCloseTo(item.factor, 6);
      if (item.lateness <= 2) {
        expect(result.timeFactor).toBeCloseTo(
          Math.max(
            ECONOMY.timeFactorMin,
            ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * item.lateness,
          ),
          6,
        );
      }
      if (item.lateness <= 2) {
        expect(result.timeFactor).toBeLessThan(previousFactor);
      } else {
        expect(result.timeFactor).toBeCloseTo(ECONOMY.timeFactorMin, 10);
      }
      previousFactor = result.timeFactor;
    }

    // No abrupt floor before 200% extra time: 100% late still pays more than the floor.
    const fullLate = paymentFor('flour', 0, 200, 22);
    expect(fullLate.timeFactor).toBeGreaterThan(ECONOMY.timeFactorMin);
    expect(fullLate.payment).toBeGreaterThan(paymentFor('flour', 0, 300, 22).payment);
  });

  test('freshness does not change pay class or pay rate tables', () => {
    expect(getSimCargo('bread').cargoClass).toBe(getSimCargo('milk').cargoClass);
    expect(getSimCargo('bread').cargoClass).toBe('chilled');
    expect(CARGO_CLASS_PAY_MULTIPLIERS.chilled).toBe(1.2);
    const bread = paymentFor('bread', 0, 82, 18);
    const aged = paymentFor('bread', 82, 82, 18);
    expect(getSimCargo('bread').payRatePerUnitPerTile).toBe(3.15);
    expect(getSimCargo('milk').payRatePerUnitPerTile).toBe(1.8);
    expect(CARGO_CLASS_PAY_MULTIPLIERS.general).toBe(1);
    expect(CARGO_CLASS_PAY_MULTIPLIERS.bulk).toBe(0.9);
    expect(aged.classMultiplier).toBe(bread.classMultiplier);
    expect(aged.classMultiplier).toBe(CARGO_CLASS_PAY_MULTIPLIERS.chilled);
    expect(aged.suitabilityMultiplier).toBe(bread.suitabilityMultiplier);
    expect(aged.vehicleTransport).toBe(bread.vehicleTransport);
    expect(aged.payment).toBeLessThanOrEqual(bread.payment);
  });
});
