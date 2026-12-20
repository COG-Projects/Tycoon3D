import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  CARGO_CLASS_PAY_MULTIPLIERS,
  ECONOMY,
  PAYMENT_RULES,
} from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../src/data/vehicles/railRoster';
import {
  CARGO_CLASSES,
  type CargoClass,
  type VehicleType,
} from '../../src/data/vehicles/types';
import { cargoValueFactor, freshTicksFor, spoilTicksFor } from '../../src/sim/cargo/lots';
import {
  calculatePayment,
  tripTotals,
  vehicleCanCarryCargo,
  vehicleTopSpeed,
  type PaymentInput,
  type PaymentVehicle,
  type TripLeg,
} from '../../src/sim/cargo/payments';
import { SIM_CARGO_TYPES, getSimCargo } from '../../src/sim/cargo/types';
import { canCarryCargoClass, getBaseSpeed } from '../../src/sim/fleet/stats';
import type { TransportKind } from '../../src/sim/fleet/types';

function findTruck(id: string): VehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((truck) => truck.id === id);
  if (!type) throw new Error(`Missing Stage 1 truck ${id}`);
  return type;
}

function findLoco(id: string): VehicleType {
  const type = RAIL_LOCO_TYPES.find((loco) => loco.id === id);
  if (!type) throw new Error(`Missing rail loco ${id}`);
  return type;
}

function findWagon(id: string): VehicleType {
  const type = RAIL_WAGON_TYPES.find((wagon) => wagon.id === id);
  if (!type) throw new Error(`Missing rail wagon ${id}`);
  return type;
}

function syntheticType(
  id: string,
  transport: TransportKind,
  cargoClasses: readonly CargoClass[],
  speedTilesPerSec: number,
): VehicleType {
  return {
    id,
    transport,
    cargoClasses: [...cargoClasses],
    speedTilesPerSec,
  } as unknown as VehicleType;
}

function truckVehicle(type: VehicleType): PaymentVehicle {
  return { transport: 'truck', unitTypes: [type] };
}

function trainVehicle(...units: VehicleType[]): PaymentVehicle {
  return { transport: 'train', unitTypes: units };
}

function expectThrows(fn: () => unknown, pattern?: RegExp): void {
  let error: unknown = null;
  try {
    fn();
  } catch (caught) {
    error = caught;
  }
  expect(error).not.toBeNull();
  expect(error).toBeInstanceOf(Error);
  if (pattern && error instanceof Error) expect(error.message).toMatch(pattern);
}

interface ExpectedInput {
  cargoId: string;
  amount: number;
  distanceTiles: number;
  tripTicks: number;
  speedTilesPerSec: number;
  suitability?: number;
  ageTicks?: number;
}

function expectedPayment(input: ExpectedInput): number {
  const cargo = getSimCargo(input.cargoId);
  const distance = Math.max(PAYMENT_RULES.minDistanceTiles, input.distanceTiles);
  const idealTicks = (distance / input.speedTilesPerSec) * SETTINGS.ticksPerSecond;
  const lateness = Math.max(0, (input.tripTicks - idealTicks) / Math.max(1, idealTicks));
  const timeFactor = Math.max(
    ECONOMY.timeFactorMin,
    Math.min(ECONOMY.timeFactorMax, ECONOMY.timeFactorMax - ECONOMY.timeFactorDrop * lateness),
  );
  const base =
    ECONOMY.deliveryFee + cargo.payRatePerUnitPerTile * input.amount * distance * timeFactor;
  return Math.max(
    0,
    Math.round(
      base *
        CARGO_CLASS_PAY_MULTIPLIERS[cargo.cargoClass] *
        (input.suitability ?? 1) *
        cargoValueFactor(input.cargoId, input.ageTicks ?? 0),
    ),
  );
}

const smallTruck = findTruck('small_truck');
const cityVan = findTruck('city_van');
const farmTanker = findTruck('farm_tanker');
const yardShunter = findLoco('yard_shunter');
const openWagon = findWagon('open_wagon');
const vanWagon = findWagon('van_wagon');
const tankWagon = findWagon('tank_wagon');
const reeferWagon = findWagon('reefer_wagon');
const mailWagon = findWagon('mail_wagon');
const flatWagon = findWagon('flat_wagon');

function vehicleForCargo(cargoId: string): PaymentVehicle {
  const cargo = getSimCargo(cargoId);
  const truck = STAGE1_VEHICLE_TYPES.find((type) => canCarryCargoClass(type, cargo.cargoClass));
  if (truck) return truckVehicle(truck);
  const wagon = RAIL_WAGON_TYPES.find((type) => canCarryCargoClass(type, cargo.cargoClass));
  if (wagon) return trainVehicle(yardShunter, wagon);
  throw new Error(`No live vehicle carries ${cargoId}`);
}

describe('CRG-010 payment formula with distance, time and cargo class', () => {
  test('short and long trips use distance and keep whole-dollar pay', () => {
    expect(getBaseSpeed(smallTruck)).toBe(2.2);
    const vehicle = truckVehicle(smallTruck);

    const shortInput: PaymentInput = {
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 2,
      tripTicks: 5,
      vehicle,
    };
    const shortSnapshot = JSON.parse(JSON.stringify(shortInput));
    const short = calculatePayment(shortInput);
    expect(shortInput).toEqual(shortSnapshot);
    expect(short.cargoId).toBe('flour');
    expect(short.cargoClass).toBe('general');
    expect(short.amount).toBe(10);
    expect(short.distanceTiles).toBe(2);
    expect(short.effectiveDistance).toBe(2);
    expect(short.tripTicks).toBe(5);
    expect(short.ageTicks).toBe(0);
    expect(short.vehicleTransport).toBe('truck');
    expect(short.speedTilesPerSec).toBe(2.2);
    expect(short.idealTicks).toBeCloseTo((2 / 2.2) * SETTINGS.ticksPerSecond, 10);
    expect(short.lateness).toBe(0);
    expect(short.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(short.classMultiplier).toBe(1);
    expect(short.suitable).toBe(true);
    expect(short.suitabilityMultiplier).toBe(1);
    expect(short.freshnessFactor).toBe(1);
    expect(short.payment).toBe(192);
    expect(short.payment).toBe(expectedPayment({ cargoId: 'flour', amount: 10, distanceTiles: 2, tripTicks: 5, speedTilesPerSec: 2.2 }));
    // Fresh general cargo by a suitable truck keeps the live single-truck formula.
    const liveFormula = Math.round(
      ECONOMY.deliveryFee +
        getSimCargo('flour').payRatePerUnitPerTile * 10 * 2 * short.timeFactor,
    );
    expect(short.payment).toBe(liveFormula);
    expect(short.payment).toBeGreaterThanOrEqual(ECONOMY.deliveryFee);
    expect(Number.isInteger(short.payment)).toBe(true);

    // Same-tile and one-tile trips pay for at least one tile, so short routes stay worth driving.
    const zeroDistance = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 0,
      tripTicks: 0,
      vehicle,
    });
    expect(zeroDistance.effectiveDistance).toBe(PAYMENT_RULES.minDistanceTiles);
    expect(zeroDistance.effectiveDistance).toBe(1);
    expect(zeroDistance.payment).toBe(166);
    const oneTile = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 1,
      tripTicks: 0,
      vehicle,
    });
    expect(oneTile.effectiveDistance).toBe(1);
    expect(oneTile.payment).toBe(166);
    expect(zeroDistance.payment).toBeGreaterThanOrEqual(ECONOMY.deliveryFee);

    // Long trips pay more in total, but less per tile than short trips.
    const long = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 40,
      tripTicks: 181,
      vehicle,
    });
    expect(long.effectiveDistance).toBe(40);
    expect(long.lateness).toBe(0);
    expect(long.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(long.payment).toBe(1172);
    expect(long.payment).toBe(
      expectedPayment({ cargoId: 'flour', amount: 10, distanceTiles: 40, tripTicks: 181, speedTilesPerSec: 2.2 }),
    );
    expect(long.payment).toBeGreaterThan(short.payment);
    expect(short.payment / short.effectiveDistance).toBeGreaterThan(
      long.payment / long.effectiveDistance,
    );

    // Every distance keeps whole-dollar money.
    for (const distanceTiles of [0, 1, 2, 5, 13, 40, 97]) {
      const result = calculatePayment({
        cargoId: 'bread',
        amount: 7,
        distanceTiles,
        tripTicks: distanceTiles * 5,
        vehicle,
      });
      expect(Number.isInteger(result.payment)).toBe(true);
      expect(result.payment).toBeGreaterThanOrEqual(0);
      expect(result.payment).toBe(
        expectedPayment({
          cargoId: 'bread',
          amount: 7,
          distanceTiles,
          tripTicks: distanceTiles * 5,
          speedTilesPerSec: 2.2,
        }),
      );
    }
  });

  test('cargo class multipliers apply to every live cargo', () => {
    // One clean trip for each cargo class: 5 units over 20 tiles, on time.
    const cases: Array<{ cargoId: string; cargoClass: CargoClass; vehicle: PaymentVehicle; multiplier: number; payment: number }> = [
      { cargoId: 'flour', cargoClass: 'general', vehicle: truckVehicle(smallTruck), multiplier: 1, payment: 398 },
      { cargoId: 'grain', cargoClass: 'bulk', vehicle: truckVehicle(smallTruck), multiplier: 0.9, payment: 283 },
      { cargoId: 'fuel', cargoClass: 'liquid', vehicle: truckVehicle(farmTanker), multiplier: 1.05, payment: 494 },
      { cargoId: 'bread', cargoClass: 'chilled', vehicle: truckVehicle(smallTruck), multiplier: 1.2, payment: 622 },
      { cargoId: 'steel', cargoClass: 'heavy', vehicle: trainVehicle(yardShunter, vanWagon), multiplier: 1.1, payment: 464 },
      { cargoId: 'mail', cargoClass: 'mail', vehicle: truckVehicle(cityVan), multiplier: 1.15, payment: 478 },
    ];
    expect(cases.map((entry) => entry.cargoClass).sort()).toEqual([...CARGO_CLASSES].sort());

    for (const entry of cases) {
      expect(getSimCargo(entry.cargoId).cargoClass).toBe(entry.cargoClass);
      const vehicle = entry.vehicle;
      expect(vehicleCanCarryCargo(vehicle, entry.cargoId)).toBe(true);
      const result = calculatePayment({
        cargoId: entry.cargoId,
        amount: 5,
        distanceTiles: 20,
        tripTicks: 0,
        vehicle,
      });
      expect(result.cargoClass).toBe(entry.cargoClass);
      expect(result.classMultiplier).toBe(entry.multiplier);
      expect(result.classMultiplier).toBe(CARGO_CLASS_PAY_MULTIPLIERS[entry.cargoClass]);
      expect(result.suitable).toBe(true);
      expect(result.suitabilityMultiplier).toBe(1);
      expect(result.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
      expect(result.payment).toBe(entry.payment);
      expect(result.payment).toBe(
        expectedPayment({
          cargoId: entry.cargoId,
          amount: 5,
          distanceTiles: 20,
          tripTicks: 0,
          speedTilesPerSec: vehicleTopSpeed(vehicle),
        }),
      );
      expect(Number.isInteger(result.payment)).toBe(true);
    }

    // All 19 live cargos use their catalog class multiplier and pay a whole amount.
    expect(SIM_CARGO_TYPES.length).toBe(19);
    for (const cargo of SIM_CARGO_TYPES) {
      const vehicle = vehicleForCargo(cargo.id);
      const result = calculatePayment({
        cargoId: cargo.id,
        amount: 3,
        distanceTiles: 10,
        tripTicks: 0,
        vehicle,
      });
      expect(result.cargoClass).toBe(cargo.cargoClass);
      expect(result.classMultiplier).toBe(CARGO_CLASS_PAY_MULTIPLIERS[cargo.cargoClass]);
      expect(result.suitable).toBe(true);
      expect(result.payment).toBeGreaterThan(0);
      expect(result.payment).toBe(
        expectedPayment({
          cargoId: cargo.id,
          amount: 3,
          distanceTiles: 10,
          tripTicks: 0,
          speedTilesPerSec: vehicleTopSpeed(vehicle),
        }),
      );
    }

    // Class multipliers stay positive and cover every class.
    expect(Object.keys(CARGO_CLASS_PAY_MULTIPLIERS).sort()).toEqual([...CARGO_CLASSES].sort());
    expect(CARGO_CLASS_PAY_MULTIPLIERS.general).toBe(1);
    for (const cargoClass of CARGO_CLASSES) {
      const multiplier = CARGO_CLASS_PAY_MULTIPLIERS[cargoClass];
      expect(Number.isFinite(multiplier)).toBe(true);
      expect(multiplier).toBeGreaterThan(0);
      expect(multiplier).toBeLessThanOrEqual(1.5);
    }
    expect(CARGO_CLASS_PAY_MULTIPLIERS.chilled).toBeGreaterThan(CARGO_CLASS_PAY_MULTIPLIERS.general);
    expect(CARGO_CLASS_PAY_MULTIPLIERS.bulk).toBeLessThan(CARGO_CLASS_PAY_MULTIPLIERS.general);
  });

  test('the time factor rewards on-time trips and lowers slow trips', () => {
    const vehicle = truckVehicle(smallTruck);
    const onTime = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      vehicle,
    });
    expect(onTime.idealTicks).toBeCloseTo(100, 6);
    expect(onTime.lateness).toBe(0);
    expect(onTime.timeFactor).toBeCloseTo(1.2, 10);
    expect(onTime.payment).toBe(708);

    const halfLate = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 150,
      vehicle,
    });
    expect(halfLate.lateness).toBeCloseTo(0.5, 6);
    expect(halfLate.timeFactor).toBeCloseTo(1.025, 6);
    expect(halfLate.payment).toBe(625);

    const fullLate = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 200,
      vehicle,
    });
    expect(fullLate.lateness).toBeCloseTo(1.0, 6);
    expect(fullLate.timeFactor).toBeCloseTo(0.85, 6);
    expect(fullLate.timeFactor).toBeGreaterThan(ECONOMY.timeFactorMin);
    expect(fullLate.payment).toBe(542);

    // CRG-026: the late-delivery penalty falls linearly to a 0.5 floor at 2x late.
    const floorLate = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 300,
      vehicle,
    });
    expect(floorLate.lateness).toBeCloseTo(2.0, 6);
    expect(floorLate.timeFactor).toBeCloseTo(ECONOMY.timeFactorMin, 6);
    expect(floorLate.payment).toBe(377);

    const veryLate = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 400,
      vehicle,
    });
    expect(veryLate.lateness).toBeCloseTo(3.0, 6);
    expect(veryLate.timeFactor).toBeCloseTo(ECONOMY.timeFactorMin, 10);
    expect(veryLate.payment).toBe(floorLate.payment);

    expect(onTime.payment).toBeGreaterThan(halfLate.payment);
    expect(halfLate.payment).toBeGreaterThan(fullLate.payment);
    expect(fullLate.payment).toBeGreaterThan(floorLate.payment);
    expect(onTime.timeFactor).toBeGreaterThan(halfLate.timeFactor);
    expect(halfLate.timeFactor).toBeGreaterThan(fullLate.timeFactor);
    expect(fullLate.timeFactor).toBeGreaterThan(floorLate.timeFactor);
    expect(veryLate.timeFactor).toBeLessThanOrEqual(ECONOMY.timeFactorMax);
    expect(veryLate.timeFactor).toBeGreaterThanOrEqual(ECONOMY.timeFactorMin);
    expect(veryLate.timeFactor).toBeCloseTo(floorLate.timeFactor, 10);

    // No bonus above the maximum for an early arrival.
    const early = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 0,
      vehicle,
    });
    expect(early.lateness).toBe(0);
    expect(early.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(early.payment).toBe(onTime.payment);

    for (const result of [onTime, halfLate, fullLate, floorLate, veryLate]) {
      expect(result.payment).toBe(
        expectedPayment({
          cargoId: 'flour',
          amount: 10,
          distanceTiles: 22,
          tripTicks: result.tripTicks,
          speedTilesPerSec: 2.2,
        }),
      );
    }

    // A slower vehicle that makes the same trip time is on time; a fast vehicle is late.
    const slowTruck = syntheticType('test_slow_truck', 'truck', ['general'], 1.5);
    const slowVehicle = truckVehicle(slowTruck);
    const slowOnTime = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 120,
      vehicle: slowVehicle,
    });
    expect(slowOnTime.speedTilesPerSec).toBe(1.5);
    expect(slowOnTime.idealTicks).toBeCloseTo((22 / 1.5) * SETTINGS.ticksPerSecond, 10);
    expect(slowOnTime.lateness).toBe(0);
    expect(slowOnTime.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(slowOnTime.payment).toBe(708);

    const fastLate = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 120,
      vehicle,
    });
    expect(fastLate.lateness).toBeCloseTo(0.2, 6);
    expect(fastLate.timeFactor).toBeCloseTo(1.13, 6);
    expect(fastLate.payment).toBe(674);
    expect(slowOnTime.idealTicks).toBeGreaterThan(fastLate.idealTicks);
    expect(slowOnTime.timeFactor).toBeGreaterThan(fastLate.timeFactor);
    expect(slowOnTime.payment).toBeGreaterThan(fastLate.payment);
    expect(fastLate.payment).toBe(
      expectedPayment({
        cargoId: 'flour',
        amount: 10,
        distanceTiles: 22,
        tripTicks: 120,
        speedTilesPerSec: 2.2,
      }),
    );
  });

  test('vehicle suitability is checked per mode', () => {
    // Trucks: small_truck takes general, bulk and chilled, and nothing else.
    const small = truckVehicle(smallTruck);
    expect(vehicleCanCarryCargo(small, 'flour')).toBe(true);
    expect(vehicleCanCarryCargo(small, 'grain')).toBe(true);
    expect(vehicleCanCarryCargo(small, 'bread')).toBe(true);
    expect(vehicleCanCarryCargo(small, 'milk')).toBe(true);
    expect(vehicleCanCarryCargo(small, 'mail')).toBe(false);
    expect(vehicleCanCarryCargo(small, 'steel')).toBe(false);
    expect(vehicleCanCarryCargo(small, 'fuel')).toBe(false);
    expect(vehicleTopSpeed(small)).toBe(2.2);

    const mailByTruck = calculatePayment({
      cargoId: 'mail',
      amount: 5,
      distanceTiles: 10,
      tripTicks: 0,
      vehicle: small,
    });
    expect(mailByTruck.suitable).toBe(false);
    expect(mailByTruck.suitabilityMultiplier).toBe(PAYMENT_RULES.unsuitableMultiplier);
    expect(mailByTruck.classMultiplier).toBe(1.15);
    expect(mailByTruck.payment).toBe(160);
    expect(mailByTruck.payment).toBe(
      expectedPayment({
        cargoId: 'mail',
        amount: 5,
        distanceTiles: 10,
        tripTicks: 0,
        speedTilesPerSec: 2.2,
        suitability: 0.5,
      }),
    );

    const mailByVan = calculatePayment({
      cargoId: 'mail',
      amount: 5,
      distanceTiles: 10,
      tripTicks: 0,
      vehicle: truckVehicle(cityVan),
    });
    expect(mailByVan.suitable).toBe(true);
    expect(mailByVan.suitabilityMultiplier).toBe(PAYMENT_RULES.suitableMultiplier);
    expect(mailByVan.payment).toBe(320);
    expect(mailByVan.payment).toBeGreaterThan(mailByTruck.payment);
    expect(mailByVan.payment).toBe(
      expectedPayment({
        cargoId: 'mail',
        amount: 5,
        distanceTiles: 10,
        tripTicks: 0,
        speedTilesPerSec: 2.8,
      }),
    );

    // Trains: the locomotive carries no cargo; wagons carry their own classes.
    const locoOnly = trainVehicle(yardShunter);
    expect(vehicleCanCarryCargo(locoOnly, 'grain')).toBe(false);
    expect(vehicleTopSpeed(locoOnly)).toBe(2.8);
    const grainByLoco = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: locoOnly,
    });
    expect(grainByLoco.suitable).toBe(false);
    expect(grainByLoco.suitabilityMultiplier).toBe(0.5);
    expect(grainByLoco.payment).toBe(141);

    const openTrain = trainVehicle(yardShunter, openWagon);
    expect(vehicleCanCarryCargo(openTrain, 'grain')).toBe(true);
    expect(vehicleCanCarryCargo(openTrain, 'flour')).toBe(false);
    expect(vehicleCanCarryCargo(openTrain, 'bread')).toBe(false);
    expect(vehicleCanCarryCargo(openTrain, 'fuel')).toBe(false);
    expect(vehicleCanCarryCargo(openTrain, 'mail')).toBe(false);
    expect(vehicleTopSpeed(openTrain)).toBe(
      Math.min(getBaseSpeed(yardShunter), getBaseSpeed(openWagon)),
    );
    expect(vehicleTopSpeed(openTrain)).toBe(2.8);
    const grainByTrain = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: openTrain,
    });
    expect(grainByTrain.suitable).toBe(true);
    expect(grainByTrain.suitabilityMultiplier).toBe(1);
    expect(grainByTrain.payment).toBe(283);
    expect(grainByTrain.payment).toBeGreaterThan(grainByLoco.payment);

    const tankTrain = trainVehicle(yardShunter, tankWagon);
    expect(vehicleCanCarryCargo(tankTrain, 'fuel')).toBe(true);
    expect(vehicleCanCarryCargo(tankTrain, 'grain')).toBe(false);
    expect(
      calculatePayment({ cargoId: 'fuel', amount: 5, distanceTiles: 20, tripTicks: 0, vehicle: tankTrain }).payment,
    ).toBe(494);
    expect(
      calculatePayment({ cargoId: 'grain', amount: 5, distanceTiles: 20, tripTicks: 0, vehicle: tankTrain }).payment,
    ).toBe(141);

    const mixedTrain = trainVehicle(yardShunter, openWagon, tankWagon);
    expect(vehicleCanCarryCargo(mixedTrain, 'grain')).toBe(true);
    expect(vehicleCanCarryCargo(mixedTrain, 'fuel')).toBe(true);
    expect(vehicleCanCarryCargo(mixedTrain, 'bread')).toBe(false);
    expect(vehicleCanCarryCargo(mixedTrain, 'flour')).toBe(false);
    expect(vehicleTopSpeed(mixedTrain)).toBe(
      Math.min(
        getBaseSpeed(yardShunter),
        getBaseSpeed(openWagon),
        getBaseSpeed(tankWagon),
      ),
    );

    const vanTrain = trainVehicle(yardShunter, vanWagon);
    expect(vehicleCanCarryCargo(vanTrain, 'flour')).toBe(true);
    expect(vehicleCanCarryCargo(vanTrain, 'steel')).toBe(true);
    expect(vehicleCanCarryCargo(vanTrain, 'grain')).toBe(false);
    expect(vehicleCanCarryCargo(vanTrain, 'bread')).toBe(false);
    expect(vehicleTopSpeed(vanTrain)).toBe(2.8);

    const reeferTrain = trainVehicle(yardShunter, reeferWagon);
    expect(vehicleCanCarryCargo(reeferTrain, 'bread')).toBe(true);
    expect(vehicleCanCarryCargo(reeferTrain, 'milk')).toBe(true);
    expect(vehicleCanCarryCargo(reeferTrain, 'medicine')).toBe(true);
    expect(vehicleCanCarryCargo(reeferTrain, 'grain')).toBe(false);

    const mailTrain = trainVehicle(yardShunter, mailWagon);
    expect(vehicleCanCarryCargo(mailTrain, 'mail')).toBe(true);
    expect(vehicleCanCarryCargo(mailTrain, 'parcels')).toBe(false); // parcels are general cargo
    expect(vehicleCanCarryCargo(mailTrain, 'flour')).toBe(false);

    const flatTrain = trainVehicle(yardShunter, flatWagon);
    expect(vehicleCanCarryCargo(flatTrain, 'steel')).toBe(true);
    expect(vehicleCanCarryCargo(flatTrain, 'machinery')).toBe(true);
    expect(vehicleCanCarryCargo(flatTrain, 'bread')).toBe(false);

    // Planes: general, mail, chilled and heavy only. Never bulk or liquid.
    const planeType = syntheticType(
      'test_plane',
      'plane',
      ['general', 'mail', 'chilled', 'heavy'],
      6,
    );
    const planeVehicle: PaymentVehicle = { transport: 'plane', unitTypes: [planeType] };
    expect(vehicleTopSpeed(planeVehicle)).toBe(6);
    expect(vehicleCanCarryCargo(planeVehicle, 'flour')).toBe(true);
    expect(vehicleCanCarryCargo(planeVehicle, 'bread')).toBe(true);
    expect(vehicleCanCarryCargo(planeVehicle, 'medicine')).toBe(true);
    expect(vehicleCanCarryCargo(planeVehicle, 'mail')).toBe(true);
    expect(vehicleCanCarryCargo(planeVehicle, 'steel')).toBe(true);
    expect(vehicleCanCarryCargo(planeVehicle, 'grain')).toBe(false);
    expect(vehicleCanCarryCargo(planeVehicle, 'fuel')).toBe(false);

    const breadByPlane = calculatePayment({
      cargoId: 'bread',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: planeVehicle,
    });
    expect(breadByPlane.suitable).toBe(true);
    expect(breadByPlane.payment).toBe(
      expectedPayment({
        cargoId: 'bread',
        amount: 5,
        distanceTiles: 20,
        tripTicks: 0,
        speedTilesPerSec: 6,
      }),
    );
    const grainByPlane = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: planeVehicle,
    });
    expect(grainByPlane.suitable).toBe(false);
    expect(grainByPlane.suitabilityMultiplier).toBe(0.5);
    expect(grainByPlane.payment).toBe(141);
    const grainByTruck = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: small,
    });
    expect(grainByPlane.payment).toBeLessThan(grainByTruck.payment);

    // Boats: tankers take liquid only; coasters and barges take their own classes.
    const tankerType = syntheticType('test_tanker', 'boat', ['liquid'], 2);
    const coasterType = syntheticType('test_coaster', 'boat', ['general', 'bulk', 'heavy'], 3);
    const bargeType = syntheticType('test_barge', 'boat', ['bulk', 'general'], 1.5);
    const tanker: PaymentVehicle = { transport: 'boat', unitTypes: [tankerType] };
    const coaster: PaymentVehicle = { transport: 'boat', unitTypes: [coasterType] };
    const barge: PaymentVehicle = { transport: 'boat', unitTypes: [bargeType] };

    expect(vehicleTopSpeed(tanker)).toBe(2);
    expect(vehicleCanCarryCargo(tanker, 'fuel')).toBe(true);
    expect(vehicleCanCarryCargo(tanker, 'crude_oil')).toBe(true);
    expect(vehicleCanCarryCargo(tanker, 'grain')).toBe(false);
    expect(vehicleCanCarryCargo(tanker, 'bread')).toBe(false);
    expect(vehicleCanCarryCargo(coaster, 'steel')).toBe(true);
    expect(vehicleCanCarryCargo(coaster, 'grain')).toBe(true);
    expect(vehicleCanCarryCargo(coaster, 'bread')).toBe(false);
    expect(vehicleCanCarryCargo(barge, 'grain')).toBe(true);
    expect(vehicleCanCarryCargo(barge, 'flour')).toBe(true);
    expect(vehicleCanCarryCargo(barge, 'steel')).toBe(false);
    expect(vehicleCanCarryCargo(barge, 'fuel')).toBe(false);

    const fuelByTanker = calculatePayment({
      cargoId: 'fuel',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: tanker,
    });
    expect(fuelByTanker.suitable).toBe(true);
    expect(fuelByTanker.payment).toBe(494);
    const grainByTanker = calculatePayment({
      cargoId: 'grain',
      amount: 5,
      distanceTiles: 20,
      tripTicks: 0,
      vehicle: tanker,
    });
    expect(grainByTanker.suitable).toBe(false);
    expect(grainByTanker.payment).toBe(141);
  });

  test('transfer legs add total distance and total trip time into one payment', () => {
    const train = trainVehicle(yardShunter, vanWagon);
    expect(vehicleCanCarryCargo(train, 'flour')).toBe(true);
    expect(vehicleTopSpeed(train)).toBe(
      Math.min(getBaseSpeed(yardShunter), getBaseSpeed(vanWagon)),
    );
    expect(vehicleTopSpeed(train)).toBe(2.8);

    const legs: TripLeg[] = [
      { distanceTiles: 10, tripTicks: 40 },
      { distanceTiles: 30, tripTicks: 80 },
    ];
    const legsBefore = JSON.parse(JSON.stringify(legs));
    expect(tripTotals(legs, 60)).toEqual({ distanceTiles: 40, tripTicks: 180 });
    expect(tripTotals(legs)).toEqual({ distanceTiles: 40, tripTicks: 120 });
    expect(tripTotals([], 25)).toEqual({ distanceTiles: 0, tripTicks: 25 });
    expect(tripTotals([])).toEqual({ distanceTiles: 0, tripTicks: 0 });
    expect(tripTotals([{ distanceTiles: 0, tripTicks: 0 }])).toEqual({ distanceTiles: 0, tripTicks: 0 });
    expect(legs).toEqual(legsBefore);

    const totals = tripTotals(legs, 60);
    const withTotals = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: totals.distanceTiles,
      tripTicks: totals.tripTicks,
      vehicle: train,
    });
    expect(withTotals.distanceTiles).toBe(40);
    expect(withTotals.tripTicks).toBe(180);
    expect(withTotals.speedTilesPerSec).toBe(2.8);
    expect(withTotals.idealTicks).toBeCloseTo((40 / 2.8) * SETTINGS.ticksPerSecond, 10);
    expect(withTotals.lateness).toBeCloseTo(0.26, 6);
    expect(withTotals.timeFactor).toBeCloseTo(1.109, 6);
    expect(withTotals.payment).toBe(1094);
    expect(withTotals.payment).toBe(
      expectedPayment({
        cargoId: 'flour',
        amount: 10,
        distanceTiles: 40,
        tripTicks: 180,
        speedTilesPerSec: 2.8,
      }),
    );

    // If the trip clock restarted at the hub, the same cargo would pay more.
    const clockRestarts = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 40,
      tripTicks: 80,
      vehicle: train,
    });
    expect(clockRestarts.lateness).toBe(0);
    expect(clockRestarts.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(clockRestarts.payment).toBe(1172);
    expect(withTotals.payment).toBeLessThan(clockRestarts.payment);
    expect(withTotals.timeFactor).toBeLessThan(clockRestarts.timeFactor);

    // The final leg alone would pay for less distance than the whole trip.
    const finalLegAlone = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 30,
      tripTicks: 80,
      vehicle: train,
    });
    expect(finalLegAlone.payment).toBe(914);
    expect(withTotals.payment).toBeGreaterThan(finalLegAlone.payment);

    // Hub storage ticks count as trip time even with the same legs and distance.
    const noStorage = tripTotals(legs, 0);
    const withoutStorage = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: noStorage.distanceTiles,
      tripTicks: noStorage.tripTicks,
      vehicle: train,
    });
    expect(noStorage.tripTicks).toBe(120);
    expect(withoutStorage.timeFactor).toBeCloseTo(ECONOMY.timeFactorMax, 10);
    expect(withoutStorage.payment).toBe(1172);
    expect(withTotals.payment).toBeLessThan(withoutStorage.payment);

    const longStorage = tripTotals(legs, 200);
    const withLongStorage = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: longStorage.distanceTiles,
      tripTicks: longStorage.tripTicks,
      vehicle: train,
    });
    expect(longStorage).toEqual({ distanceTiles: 40, tripTicks: 320 });
    expect(withLongStorage.timeFactor).toBeCloseTo(0.766, 6);
    expect(withLongStorage.timeFactor).toBeGreaterThan(ECONOMY.timeFactorMin);
    expect(withLongStorage.payment).toBe(799);
    expect(withLongStorage.payment).toBeLessThan(withTotals.payment);
    expect(withLongStorage.payment).toBe(
      expectedPayment({
        cargoId: 'flour',
        amount: 10,
        distanceTiles: 40,
        tripTicks: 320,
        speedTilesPerSec: 2.8,
      }),
    );

    // A truck-first, train-second transfer uses the final train for mode and speed.
    const truckLeg = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 40,
      vehicle: truckVehicle(smallTruck),
    });
    expect(truckLeg.speedTilesPerSec).toBe(2.2);
    expect(truckLeg.vehicleTransport).toBe('truck');
    expect(withTotals.vehicleTransport).toBe('train');
    expect(Number.isInteger(withTotals.payment)).toBe(true);
    expect(Number.isInteger(truckLeg.payment)).toBe(true);
  });

  test('cargo age lowers payment through the CRG-008 value factor', () => {
    const vehicle = truckVehicle(smallTruck);
    const fresh = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      vehicle,
    });
    expect(fresh.ageTicks).toBe(0);
    expect(fresh.freshnessFactor).toBe(1);
    expect(fresh.payment).toBe(708);

    const aged90 = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      ageTicks: 90 * 20,
      vehicle,
    });
    expect(aged90.freshnessFactor).toBeCloseTo(0.4, 10);
    expect(aged90.payment).toBe(283);
    expect(aged90.payment).toBeLessThan(fresh.payment);

    const aged100 = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      ageTicks: 100 * 20,
      vehicle,
    });
    expect(aged100.freshnessFactor).toBeCloseTo(0.3, 10);
    expect(aged100.payment).toBe(212);

    const aged129 = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      ageTicks: 129 * 20,
      vehicle,
    });
    expect(aged129.freshnessFactor).toBeCloseTo(0.01, 10);
    expect(aged129.payment).toBe(7);

    const spoiled = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      ageTicks: spoilTicksFor('flour'),
      vehicle,
    });
    expect(spoiled.ageTicks).toBe(2600);
    expect(spoiled.freshnessFactor).toBe(0);
    expect(spoiled.payment).toBe(0);

    const pastSpoil = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 22,
      tripTicks: 60,
      ageTicks: 2800,
      vehicle,
    });
    expect(pastSpoil.freshnessFactor).toBe(0);
    expect(pastSpoil.payment).toBe(0);

    expect(fresh.payment).toBeGreaterThan(aged90.payment);
    expect(aged90.payment).toBeGreaterThan(aged100.payment);
    expect(aged100.payment).toBeGreaterThan(aged129.payment);
    expect(aged129.payment).toBeGreaterThan(spoiled.payment);
    expect(spoiled.payment).toBe(pastSpoil.payment);
    for (const result of [fresh, aged90, aged100, aged129]) {
      expect(result.payment).toBe(
        expectedPayment({
          cargoId: 'flour',
          amount: 10,
          distanceTiles: 22,
          tripTicks: 60,
          speedTilesPerSec: 2.2,
          ageTicks: result.ageTicks,
        }),
      );
    }

    // CRG-026 bread: full pay fresh, 90% at 5 days, nothing at its 14-day spoil day.
    const breadFresh = calculatePayment({
      cargoId: 'bread',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 0,
      vehicle,
    });
    expect(breadFresh.payment).toBe(622);
    const breadAged = calculatePayment({
      cargoId: 'bread',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 0,
      ageTicks: 100,
      vehicle,
    });
    expect(breadAged.freshnessFactor).toBeCloseTo(0.9, 10);
    expect(breadAged.payment).toBe(559);
    expect(breadAged.payment).toBeLessThan(breadFresh.payment);
    expect(
      calculatePayment({
        cargoId: 'bread',
        amount: 10,
        distanceTiles: 10,
        tripTicks: 0,
        ageTicks: spoilTicksFor('bread'),
        vehicle,
      }).payment,
    ).toBe(0);

    // Every live cargo loses pay as it ages and pays nothing at its spoil day.
    for (const cargo of SIM_CARGO_TYPES) {
      const cargoVehicle = vehicleForCargo(cargo.id);
      const freshTicks = freshTicksFor(cargo.id);
      const spoilTicks = spoilTicksFor(cargo.id);
      const ages = [0, freshTicks, freshTicks + 20, spoilTicks - 20, spoilTicks];
      const payments = ages.map(
        (ageTicks) =>
          calculatePayment({
            cargoId: cargo.id,
            amount: 10,
            distanceTiles: 10,
            tripTicks: 0,
            ageTicks,
            vehicle: cargoVehicle,
          }).payment,
      );
      expect(Number.isInteger(payments[0])).toBe(true);
      expect(payments[0]).toBeGreaterThan(0);
      expect(payments[1]).toBe(payments[0]);
      expect(payments[2]).toBeLessThan(payments[1]);
      expect(payments[3]).toBeLessThan(payments[2]);
      expect(payments[3]).toBeGreaterThan(0);
      expect(payments[4]).toBe(0);
    }
  });

  test('bad payment input fails clearly', () => {
    expect(PAYMENT_RULES).toEqual({
      minDistanceTiles: 1,
      suitableMultiplier: 1,
      unsuitableMultiplier: 0.5,
    });
    const vehicle = truckVehicle(smallTruck);
    const baseInput: PaymentInput = {
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 10,
      tripTicks: 20,
      vehicle,
    };

    expectThrows(() => calculatePayment(null as unknown as PaymentInput), /missing/);
    expectThrows(() => calculatePayment([] as unknown as PaymentInput), /missing/);
    expectThrows(
      () => calculatePayment({ ...baseInput, cargoId: 'not_a_cargo' }),
      /Unknown Stage 1 cargo/,
    );
    expectThrows(() => calculatePayment({ ...baseInput, amount: 0 }), /amount/);
    expectThrows(() => calculatePayment({ ...baseInput, amount: -1 }), /amount/);
    expectThrows(() => calculatePayment({ ...baseInput, amount: 1.5 }), /amount/);
    expectThrows(() => calculatePayment({ ...baseInput, amount: Number.NaN }), /amount/);
    expectThrows(() => calculatePayment({ ...baseInput, distanceTiles: -1 }), /distance/);
    expectThrows(() => calculatePayment({ ...baseInput, distanceTiles: Number.NaN }), /distance/);
    expectThrows(
      () => calculatePayment({ ...baseInput, distanceTiles: Number.POSITIVE_INFINITY }),
      /distance/,
    );
    expectThrows(() => calculatePayment({ ...baseInput, tripTicks: -1 }), /Trip ticks/);
    expectThrows(() => calculatePayment({ ...baseInput, tripTicks: 1.5 }), /Trip ticks/);
    expectThrows(() => calculatePayment({ ...baseInput, tripTicks: Number.NaN }), /Trip ticks/);
    expectThrows(() => calculatePayment({ ...baseInput, ageTicks: -1 }), /Cargo ticks/);
    expectThrows(() => calculatePayment({ ...baseInput, ageTicks: 1.5 }), /Cargo ticks/);
    expectThrows(
      () => calculatePayment({ ...baseInput, ageTicks: null as unknown as number }),
      /Cargo ticks/,
    );
    expectThrows(
      () => calculatePayment({ ...baseInput, vehicle: null as unknown as PaymentVehicle }),
      /vehicle is missing/,
    );
    expectThrows(
      () => calculatePayment({ ...baseInput, vehicle: {} as PaymentVehicle }),
      /Unknown vehicle transport/,
    );
    expectThrows(
      () =>
        calculatePayment({
          ...baseInput,
          vehicle: { transport: 'hovercraft', unitTypes: [] } as unknown as PaymentVehicle,
        }),
      /Unknown vehicle transport: hovercraft/,
    );
    expectThrows(
      () => calculatePayment({ ...baseInput, vehicle: { transport: 'truck', unitTypes: [] } }),
      /at least one unit type/,
    );
    expectThrows(
      () => calculatePayment({ ...baseInput, vehicle: { transport: 'train', unitTypes: [smallTruck] } }),
      /is not a train/,
    );
    expectThrows(
      () => calculatePayment({ ...baseInput, vehicle: { transport: 'plane', unitTypes: [vanWagon] } }),
      /is not a plane/,
    );
    expectThrows(
      () =>
        calculatePayment({
          ...baseInput,
          vehicle: { transport: 'truck', unitTypes: [null] } as unknown as PaymentVehicle,
        }),
      /unit must be a vehicle type object/,
    );
    expectThrows(
      () =>
        calculatePayment({
          ...baseInput,
          vehicle: { transport: 'truck', unitTypes: [{ transport: 'truck' }] } as unknown as PaymentVehicle,
        }),
      /needs an id/,
    );
    expectThrows(
      () =>
        vehicleTopSpeed(
          truckVehicle(syntheticType('test_zero_speed', 'truck', ['general'], 0)),
        ),
      /speed/,
    );
    expectThrows(
      () => vehicleCanCarryCargo(vehicle, 'not_a_cargo'),
      /Unknown Stage 1 cargo/,
    );
    expectThrows(
      () => vehicleCanCarryCargo({ transport: 'train', unitTypes: [smallTruck] }, 'flour'),
      /is not a train/,
    );

    expectThrows(() => tripTotals(null as unknown as TripLeg[]), /must be a list/);
    expectThrows(() => tripTotals([null as unknown as TripLeg]), /must be an object/);
    expectThrows(
      () => tripTotals([{ distanceTiles: -1, tripTicks: 0 }]),
      /distance/,
    );
    expectThrows(
      () => tripTotals([{ distanceTiles: Number.NaN, tripTicks: 0 }]),
      /distance/,
    );
    expectThrows(
      () => tripTotals([{ distanceTiles: 1, tripTicks: -1 }]),
      /Trip ticks/,
    );
    expectThrows(
      () => tripTotals([{ distanceTiles: 1, tripTicks: 1.5 }]),
      /Trip ticks/,
    );
    expectThrows(() => tripTotals([], -1), /storage ticks/);
    expectThrows(() => tripTotals([], 1.5), /storage ticks/);
    expectThrows(() => tripTotals([], '5' as unknown as number), /storage ticks/);

    // The modules stay plain TypeScript with no Three.js import.
    for (const file of ['payments.ts', 'lots.ts']) {
      const source = readFileSync(
        path.join(import.meta.dir, '..', '..', 'src', 'sim', 'cargo', file),
        'utf8',
      );
      expect(source).not.toMatch(/from\s+['"]three['"]/);
      expect(source).not.toMatch(/from\s+['"].*three/i);
    }
  });
});
