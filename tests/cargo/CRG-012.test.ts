import { describe, expect, test } from 'bun:test';
import { INDUSTRY_CATALOG } from '../../src/data/industries/catalog';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import type { VehicleType } from '../../src/data/vehicles/types';
import {
  CONSUMER_STOCK_CAP,
  consumerDemandPerTick,
} from '../../src/sim/cargo/consumerDemand';
import {
  CONSUMER_DEMAND_SCALE,
  acceptConsumerDelivery,
  advanceConsumerAccount,
  advanceConsumerAccountDays,
  consumerDailyDemandFixed,
  createConsumerAccount,
  type ConsumerAccount,
  type ConsumerDeliveryTrip,
} from '../../src/sim/cargo/demand';
import { calculatePayment, type PaymentVehicle } from '../../src/sim/cargo/payments';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';

function findTruck(id: string): VehicleType {
  const type = STAGE1_VEHICLE_TYPES.find((truck) => truck.id === id);
  if (!type) throw new Error(`Missing Stage 1 truck ${id}`);
  return type;
}

function truckVehicle(type: VehicleType): PaymentVehicle {
  return { transport: 'truck', unitTypes: [type] };
}

const smallTruck = findTruck('small_truck'); // carries general, bulk and chilled.
const miniTipper = findTruck('mini_tipper'); // bulk only: unsuitable for bread.
const suitableTrip: ConsumerDeliveryTrip = {
  distanceTiles: 6,
  tripTicks: 12,
  vehicle: truckVehicle(smallTruck),
};
const powerTrip: ConsumerDeliveryTrip = {
  distanceTiles: 9,
  tripTicks: 15,
  vehicle: truckVehicle(miniTipper), // coal is bulk.
};

function totalAccepted(account: ConsumerAccount): number {
  return Object.values(account.accepted).reduce((sum, amount) => sum + amount, 0);
}

describe('CRG-012 cargo acceptance and consumer demand', () => {
  test('daily demand comes from the canonical consumer recipes in fixed point', () => {
    expect(CONSUMER_DEMAND_SCALE).toBe(1_000_000);
    expect(consumerDailyDemandFixed('market')).toEqual({
      bread: 2_000_000,
      goods: 1_200_000,
      machinery: 900_000,
    });
    expect(consumerDailyDemandFixed('cold_store')).toEqual({ milk: 1_500_000 });
    expect(consumerDailyDemandFixed('furniture_store')).toEqual({ furniture: 1_500_000 });
    expect(consumerDailyDemandFixed('fuel_depot')).toEqual({ fuel: 1_000_000 });
    expect(consumerDailyDemandFixed('pharmacy')).toEqual({ medicine: 1_000_000 });
    expect(consumerDailyDemandFixed('power_plant')).toEqual({
      coal: 1_500_000,
      fuel: 500_000,
    });
    expect(consumerDailyDemandFixed('sorting_hub')).toEqual({
      mail: 1_500_000,
      parcels: 1_500_000,
    });

    // Daily fixed demand matches the CRG-016 per-tick demand for every consumer.
    for (const industry of INDUSTRY_CATALOG) {
      const daily = consumerDailyDemandFixed(industry.id);
      if (industry.kind !== 'consumer') {
        expect(daily).toEqual({});
        expect(() => createConsumerAccount(industry.id)).toThrow('not a consumer');
        continue;
      }
      const perTick = consumerDemandPerTick(industry.id);
      expect(Object.keys(daily).sort()).toEqual(Object.keys(perTick).sort());
      for (const [cargoId, value] of Object.entries(perTick)) {
        expect(daily[cargoId]).toBe(value * TICKS_PER_DAY);
        expect(daily[cargoId]! % TICKS_PER_DAY).toBe(0);
      }
      expect(Object.keys(daily).length).toBeGreaterThan(0);
    }
  });

  test('consumers accept only compatible cargo and pay for accepted units on delivery', () => {
    const account = createConsumerAccount('market');
    const vehicle = truckVehicle(smallTruck);

    // Market takes at most 2 bread on day 0. Of 5 offered bread, 2 are accepted and paid.
    const expected = calculatePayment({
      cargoId: 'bread',
      amount: 2,
      distanceTiles: 6,
      tripTicks: 12,
      vehicle,
    });
    const result = acceptConsumerDelivery(account, 'bread', 5, suitableTrip);
    expect(result).toEqual({
      industryId: 'market',
      cargoId: 'bread',
      requested: 5,
      accepted: 2,
      rejected: 3,
      incompatible: 0,
      overDemand: 3,
      overStock: 0,
      payment: expected.payment,
      paymentResult: expected,
    });
    expect(Number.isInteger(result.payment)).toBe(true);
    expect(result.payment).toBeGreaterThan(0);
    expect(account.paid).toBe(expected.payment);
    expect(account.accepted).toEqual({ bread: 2 });
    expect(account.rejected).toEqual({ bread: 3 });
    expect(account.acceptedToday).toEqual({ bread: 2 });
    expect(account.consumer.stock).toEqual({ bread: 2 });
    expect(account.consumer.delivered).toEqual({ bread: 2 });

    // Same-day extra bread is rejected by the daily demand limit and pays nothing.
    const extra = acceptConsumerDelivery(account, 'bread', 1, suitableTrip);
    expect(extra).toMatchObject({
      accepted: 0,
      rejected: 1,
      incompatible: 0,
      overDemand: 1,
      overStock: 0,
      payment: 0,
      paymentResult: null,
    });
    expect(account.paid).toBe(expected.payment);

    // Incompatible cargo is rejected and never enters stock or pays.
    const grain = acceptConsumerDelivery(account, 'grain', 4, suitableTrip);
    expect(grain).toMatchObject({
      requested: 4,
      accepted: 0,
      rejected: 4,
      incompatible: 4,
      overDemand: 0,
      overStock: 0,
      payment: 0,
      paymentResult: null,
    });
    expect(account.consumer.stock.grain).toBeUndefined();
    expect(account.rejected.grain).toBe(4);
    expect(account.paid).toBe(expected.payment);

    const cold = createConsumerAccount('cold_store');
    expect(acceptConsumerDelivery(cold, 'bread', 2, suitableTrip)).toMatchObject({
      accepted: 0,
      rejected: 2,
      incompatible: 2,
      payment: 0,
    });
    expect(cold.consumer.stock).toEqual({});

    // Unknown cargo is rejected like incompatible cargo.
    const unknown = acceptConsumerDelivery(account, 'not_a_cargo', 2, suitableTrip);
    expect(unknown).toMatchObject({
      accepted: 0,
      rejected: 2,
      incompatible: 2,
      payment: 0,
      paymentResult: null,
    });

    // A suitable vehicle pays more than an unsuitable one for the same accepted unit.
    const tipperTrip: ConsumerDeliveryTrip = {
      distanceTiles: 6,
      tripTicks: 12,
      vehicle: truckVehicle(miniTipper),
    };
    const other = createConsumerAccount('market');
    const unsuitable = acceptConsumerDelivery(other, 'bread', 1, tipperTrip);
    const suitableOne = calculatePayment({
      cargoId: 'bread',
      amount: 1,
      distanceTiles: 6,
      tripTicks: 12,
      vehicle,
    });
    const unsuitableOne = calculatePayment({
      cargoId: 'bread',
      amount: 1,
      distanceTiles: 6,
      tripTicks: 12,
      vehicle: tipperTrip.vehicle,
    });
    expect(unsuitable.accepted).toBe(1);
    expect(unsuitable.paymentResult).toEqual(unsuitableOne);
    expect(unsuitable.paymentResult?.suitable).toBe(false);
    expect(unsuitable.payment).toBe(unsuitableOne.payment);
    expect(unsuitable.payment).toBeLessThan(suitableOne.payment);
    expect(other.paid).toBe(unsuitable.payment);

    // Zero units do nothing and pay nothing.
    const zero = acceptConsumerDelivery(account, 'goods', 0, suitableTrip);
    expect(zero).toMatchObject({
      requested: 0,
      accepted: 0,
      rejected: 0,
      incompatible: 0,
      overDemand: 0,
      overStock: 0,
      payment: 0,
      paymentResult: null,
    });
    expect(account.accepted.goods).toBeUndefined();
  });

  test('daily demand limits how much a consumer takes per day and rolls over at day end', () => {
    const account = createConsumerAccount('market');
    expect(account.day).toBe(0);
    expect(account.tickInDay).toBe(0);
    // Market daily demand: bread 2.0, goods 1.2, machinery 0.9. Day 0 takes 2, 1 and 0.
    expect(account.remainingToday).toEqual({ bread: 2, goods: 1 });
    expect(account.carry).toEqual({ goods: 200_000, machinery: 900_000 });

    expect(acceptConsumerDelivery(account, 'bread', 2, suitableTrip)).toMatchObject({
      accepted: 2,
      rejected: 0,
    });
    expect(account.remainingToday.bread).toBeUndefined();
    expect(acceptConsumerDelivery(account, 'goods', 2, suitableTrip)).toMatchObject({
      accepted: 1,
      rejected: 1,
      overDemand: 1,
    });

    // One game day passes: the 2 bread and 1 goods in stock are eaten, today's accepted
    // count clears and the next allowance is set. Goods 0.2 and machinery 0.9 carry to day 1.
    const day1 = advanceConsumerAccountDays(account, 1);
    expect(day1.daysPassed).toBe(1);
    expect(day1.consumed).toEqual({ bread: 2, goods: 1 });
    expect(account.day).toBe(1);
    expect(account.tickInDay).toBe(0);
    expect(account.acceptedToday).toEqual({});
    expect(account.consumer.stock).toEqual({});
    expect(account.remainingToday).toEqual({ bread: 2, goods: 1, machinery: 1 });
    expect(account.carry).toEqual({ goods: 400_000, machinery: 800_000 });

    // A day with no deliveries does not pile up whole demand: day 2 is the same allowance.
    advanceConsumerAccountDays(account, 1);
    expect(account.day).toBe(2);
    expect(account.remainingToday).toEqual({ bread: 2, goods: 1, machinery: 1 });
    expect(account.carry).toEqual({ goods: 600_000, machinery: 700_000 });

    // A per-day cap: market accepts at most 2 bread on any one day.
    expect(acceptConsumerDelivery(account, 'bread', 3, suitableTrip)).toMatchObject({
      accepted: 2,
      rejected: 1,
      overDemand: 1,
    });
    expect(acceptConsumerDelivery(account, 'bread', 1, suitableTrip)).toMatchObject({
      accepted: 0,
      rejected: 1,
      overDemand: 1,
    });
    advanceConsumerAccountDays(account, 1);
    expect(account.remainingToday.bread).toBe(2);

    // Fractional daily demand builds up: machinery 0.9 per day takes 1 unit on days
    // 1..9 and 0 on day 0, so exactly 9 units are accepted in 10 days.
    const fractional = createConsumerAccount('market');
    let acceptedMachinery = 0;
    for (let day = 0; day < 10; day++) {
      const offer = day === 1 ? 3 : 1;
      const result = acceptConsumerDelivery(fractional, 'machinery', offer, suitableTrip);
      if (day === 0) {
        expect(result).toMatchObject({
          accepted: 0,
          rejected: 1,
          incompatible: 0,
          overDemand: 1,
          overStock: 0,
        });
      } else {
        expect(result.accepted).toBe(1);
        expect(result.overDemand).toBe(offer - 1);
        acceptedMachinery += result.accepted;
      }
      advanceConsumerAccountDays(fractional, 1);
    }
    expect(acceptedMachinery).toBe(9);
    expect(fractional.accepted.machinery).toBe(9);
    expect(fractional.day).toBe(10);
    // Ten days later the cycle is back where it started.
    expect(fractional.remainingToday).toEqual({ bread: 2, goods: 1 });
    expect(fractional.carry).toEqual({ goods: 200_000, machinery: 900_000 });

    // Cold store: milk 1.5 per day alternates 1 and 2 units per day.
    const cold = createConsumerAccount('cold_store');
    expect(cold.remainingToday).toEqual({ milk: 1 });
    expect(cold.carry).toEqual({ milk: 500_000 });
    advanceConsumerAccountDays(cold, 1);
    expect(cold.remainingToday).toEqual({ milk: 2 });
    expect(cold.carry).toEqual({});
    advanceConsumerAccountDays(cold, 1);
    expect(cold.remainingToday).toEqual({ milk: 1 });
    expect(cold.carry).toEqual({ milk: 500_000 });
  });

  test('stock cap caps deliveries and accepted cargo is consumed over time', () => {
    // Market stock starts at 9 bread: room for 1 under the cap of 10.
    expect(CONSUMER_STOCK_CAP).toBe(10);
    const account = createConsumerAccount('market', { stock: { bread: 9 } });
    expect(account.remainingToday).toEqual({ bread: 2, goods: 1 });

    const first = acceptConsumerDelivery(account, 'bread', 2, suitableTrip);
    expect(first).toMatchObject({
      requested: 2,
      accepted: 1,
      rejected: 1,
      incompatible: 0,
      overDemand: 0,
      overStock: 1,
    });
    expect(account.consumer.stock.bread).toBe(10);
    expect(account.paid).toBe(first.payment);
    // Stock left no room for the second unit, so 1 unit of today's demand remains.
    expect(account.remainingToday.bread).toBe(1);

    // Half a day eats 1 bread (2.0 per day), opens room, and the rest of today's demand fits.
    const half = advanceConsumerAccount(account, TICKS_PER_DAY / 2);
    expect(half.daysPassed).toBe(0);
    expect(half.consumed).toEqual({ bread: 1 });
    expect(account.day).toBe(0);
    expect(account.tickInDay).toBe(10);
    expect(account.consumer.stock.bread).toBe(9);
    const second = acceptConsumerDelivery(account, 'bread', 1, suitableTrip);
    expect(second).toMatchObject({ accepted: 1, rejected: 0, overStock: 0 });
    expect(account.consumer.stock.bread).toBe(10);
    expect(account.remainingToday.bread).toBeUndefined();

    // Same-day third delivery is over demand and pays nothing.
    const third = acceptConsumerDelivery(account, 'bread', 1, suitableTrip);
    expect(third).toMatchObject({ accepted: 0, rejected: 1, overDemand: 1, payment: 0 });

    // Finish the day: 1 more bread eaten, day rolls over, new allowance is 2.
    const rest = advanceConsumerAccount(account, TICKS_PER_DAY / 2);
    expect(rest.daysPassed).toBe(1);
    expect(rest.consumed).toEqual({ bread: 1 });
    expect(account.day).toBe(1);
    expect(account.tickInDay).toBe(0);
    expect(account.consumer.stock.bread).toBe(9);
    expect(account.remainingToday.bread).toBe(2);
    expect(account.accepted.bread).toBe(2);
    expect(account.acceptedToday).toEqual({});

    // A full store rejects a compatible delivery with overStock, not incompatible.
    const full = createConsumerAccount('market', { stock: { bread: CONSUMER_STOCK_CAP } });
    const capped = acceptConsumerDelivery(full, 'bread', 1, suitableTrip);
    expect(capped).toMatchObject({
      accepted: 0,
      rejected: 1,
      incompatible: 0,
      overDemand: 0,
      overStock: 1,
      payment: 0,
      paymentResult: null,
    });
    expect(full.consumer.stock.bread).toBe(CONSUMER_STOCK_CAP);

    // Power plant burns coal 1.5 per day and fuel 0.5 per day from stock.
    const power = createConsumerAccount('power_plant', { stock: { coal: 7, fuel: 4 } });
    expect(power.remainingToday).toEqual({ coal: 1 });
    expect(power.carry).toEqual({ coal: 500_000, fuel: 500_000 });
    const twoDays = advanceConsumerAccountDays(power, 2);
    expect(twoDays.consumed).toEqual({ coal: 3, fuel: 1 });
    expect(power.consumer.stock).toEqual({ coal: 4, fuel: 3 });
    // Day 2 allowance is coal 1 (day 1 took 2); a second coal is over daily demand.
    const powerPaid = acceptConsumerDelivery(power, 'coal', 2, powerTrip);
    expect(powerPaid).toMatchObject({
      accepted: 1,
      rejected: 1,
      incompatible: 0,
      overDemand: 1,
      overStock: 0,
    });
    expect(powerPaid.payment).toBeGreaterThan(0);
    expect(powerPaid.paymentResult?.payment).toBe(powerPaid.payment);
    expect(power.consumer.stock.coal).toBe(5);
    expect(power.paid).toBe(powerPaid.payment);
  });

  test('state is deterministic, JSON-safe and resumes the same after a save round-trip', () => {
    const run = (account: ConsumerAccount): void => {
      acceptConsumerDelivery(account, 'bread', 2, suitableTrip);
      acceptConsumerDelivery(account, 'goods', 1, suitableTrip);
      acceptConsumerDelivery(account, 'grain', 1, suitableTrip);
      advanceConsumerAccountDays(account, 2);
      acceptConsumerDelivery(account, 'bread', 2, suitableTrip);
      advanceConsumerAccount(account, 7);
    };
    const a = createConsumerAccount('market');
    const b = createConsumerAccount('market');
    run(a);
    run(b);
    expect(a).toEqual(b);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);

    // A snapshot taken mid-run continues identically to the live account.
    const live = createConsumerAccount('market', { stock: { bread: 1 } });
    const paused = createConsumerAccount('market', { stock: { bread: 1 } });
    for (const account of [live, paused]) {
      acceptConsumerDelivery(account, 'goods', 1, suitableTrip);
      advanceConsumerAccount(account, 13);
    }
    const restored = JSON.parse(JSON.stringify(paused)) as ConsumerAccount;
    for (const account of [live, restored]) {
      acceptConsumerDelivery(account, 'bread', 2, suitableTrip);
      advanceConsumerAccountDays(account, 3);
      acceptConsumerDelivery(account, 'machinery', 1, suitableTrip);
    }
    expect(restored).toEqual(live);
    expect(restored.paid).toBe(live.paid);
    expect(totalAccepted(restored)).toBe(totalAccepted(live));

    // Bad inputs throw without changing state.
    const guard = createConsumerAccount('pharmacy');
    const before = JSON.stringify(guard);
    expect(() => acceptConsumerDelivery(guard, 'medicine', -1, suitableTrip)).toThrow(
      'whole number',
    );
    expect(() => acceptConsumerDelivery(guard, 'medicine', 1.5, suitableTrip)).toThrow(
      'whole number',
    );
    expect(() => advanceConsumerAccount(guard, -1)).toThrow('whole number');
    expect(() => advanceConsumerAccount(guard, 1.5)).toThrow('whole number');
    expect(() => advanceConsumerAccountDays(guard, -1)).toThrow('whole number');
    expect(() => advanceConsumerAccountDays(guard, 1.5)).toThrow('whole number');
    expect(() =>
      createConsumerAccount('market', { stock: { bread: CONSUMER_STOCK_CAP + 1 } }),
    ).toThrow('cap');
    expect(() => createConsumerAccount('market', { stock: { grain: 1 } })).toThrow(
      'does not take cargo',
    );
    expect(() => createConsumerAccount('market', { stock: { bread: -1 } })).toThrow(
      'whole number',
    );
    expect(() => createConsumerAccount('not_an_industry')).toThrow('Unknown industry type');
    expect(() => createConsumerAccount('market', null as never)).toThrow('options');
    expect(JSON.stringify(guard)).toBe(before);

    // Bad trip data throws before any state change: nothing is stocked and nothing is paid.
    expect(() => acceptConsumerDelivery(guard, 'medicine', 1, null as never)).toThrow('trip');
    expect(() =>
      acceptConsumerDelivery(guard, 'medicine', 1, {
        distanceTiles: -1,
        tripTicks: 1,
        vehicle: suitableTrip.vehicle,
      }),
    ).toThrow('distance');
    expect(JSON.stringify(guard)).toBe(before);
    expect(guard.paid).toBe(0);
    expect(guard.consumer.stock).toEqual({});

    const other = createConsumerAccount('pharmacy');
    const accepted = acceptConsumerDelivery(other, 'medicine', 1, {
      distanceTiles: 4,
      tripTicks: 8,
      vehicle: suitableTrip.vehicle,
    });
    expect(accepted.accepted).toBe(1);
    // Daily medicine demand is 1.0 per day, so a same-day offer is capped before pay.
    const acceptedBefore = JSON.stringify(other);
    const wrongVehicle = acceptConsumerDelivery(other, 'medicine', 1, {
      distanceTiles: 4,
      tripTicks: 8,
      vehicle: { transport: 'plane', unitTypes: [smallTruck] },
    });
    expect(wrongVehicle.accepted).toBe(0);
    expect(wrongVehicle.overDemand).toBe(1);
    expect(wrongVehicle.payment).toBe(0);
    expect(other.accepted).toEqual({ medicine: 1 });
    expect(other.paid).toBe(accepted.payment);
    expect(other.consumer.stock).toEqual({ medicine: 1 });
    expect(other.rejected.medicine).toBe(1);
    expect(JSON.parse(acceptedBefore).paid).toBe(accepted.payment);

    // On the next day an accepted delivery with a bad vehicle transport throws cleanly.
    advanceConsumerAccountDays(other, 1);
    const nextDayBefore = JSON.stringify(other);
    expect(() =>
      acceptConsumerDelivery(other, 'medicine', 1, {
        distanceTiles: 4,
        tripTicks: 8,
        vehicle: { transport: 'plane', unitTypes: [smallTruck] },
      }),
    ).toThrow('not a plane');
    expect(JSON.stringify(other)).toBe(nextDayBefore);

    // Forged non-consumer accounts are refused.
    const forged = { ...other, industryId: 'farm' } as unknown as ConsumerAccount;
    expect(() => acceptConsumerDelivery(forged, 'grain', 1, suitableTrip)).toThrow(
      'not a consumer',
    );
    expect(() => advanceConsumerAccount(forged, 1)).toThrow('not a consumer');
  });

  test('consumer demand calculations are deterministic, JSON-safe and use shared payments', () => {
    const a = createConsumerAccount('market');
    const b = createConsumerAccount('market');
    for (const account of [a, b]) {
      expect(acceptConsumerDelivery(account, 'bread', 5, suitableTrip)).toMatchObject({
        accepted: 2,
        rejected: 3,
      });
      advanceConsumerAccountDays(account, 1);
      expect(acceptConsumerDelivery(account, 'goods', 2, suitableTrip)).toMatchObject({
        accepted: 1,
        rejected: 1,
      });
    }
    expect(a).toEqual(b);
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    const fresh = createConsumerAccount('market');
    const delivery = acceptConsumerDelivery(fresh, 'bread', 1, suitableTrip);
    const expected = calculatePayment({
      cargoId: 'bread',
      amount: 1,
      distanceTiles: suitableTrip.distanceTiles,
      tripTicks: suitableTrip.tripTicks,
      vehicle: truckVehicle(smallTruck),
    });
    expect(delivery.paymentResult).toEqual(expected);
    expect(delivery.payment).toBe(expected.payment);
    expect(consumerDailyDemandFixed('market')).toEqual(consumerDailyDemandFixed('market'));
  });
});
