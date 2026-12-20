import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CARGO_AGE_PROFILES, type CargoAgeProfile } from '../../src/data/cargo/catalog';
import {
  LOTS_SAVE_VERSION,
  addLot,
  ageDays,
  ageLot,
  ageLots,
  cargoValueFactor,
  freshTicksFor,
  isLotSpoiled,
  loadLots,
  lotUnitValue,
  lotValueFactor,
  mergeLots,
  saveLots,
  spoilTicksFor,
  ticksUntilSpoiled,
  valueFactorAtDays,
} from '../../src/sim/cargo/lots';
import { SIM_CARGO_TYPES, getSimCargo } from '../../src/sim/cargo/types';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import type { CargoLot } from '../../src/sim/fleet/types';

interface LotFields {
  id: number;
  cargoId?: string;
  amount?: number;
  ageTicks?: number;
  sourceId?: number | null;
  stopId?: number | null;
  ownerCompanyId?: number | null;
}

function makeLot(overrides: LotFields): CargoLot {
  return {
    id: overrides.id,
    cargoId: overrides.cargoId ?? 'grain',
    amount: overrides.amount ?? 5,
    ageTicks: overrides.ageTicks ?? 0,
    sourceId: overrides.sourceId === undefined ? 3 : overrides.sourceId,
    stopId: overrides.stopId === undefined ? 11 : overrides.stopId,
    ownerCompanyId: overrides.ownerCompanyId === undefined ? null : overrides.ownerCompanyId,
  };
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

function shuffled<T>(items: readonly T[]): T[] {
  return [...items].reverse();
}

describe('CRG-008 aged cargo lots and decay', () => {
  test('every live cargo keeps full value, decays by profile and spoils on time', () => {
    expect(TICKS_PER_DAY).toBe(20);
    expect(SIM_CARGO_TYPES.length).toBe(19);

    for (const cargo of SIM_CARGO_TYPES) {
      const profile = cargo.age;
      const freshTicks = profile.freshDays * TICKS_PER_DAY;
      const spoilTicks = profile.spoilDays * TICKS_PER_DAY;
      expect(freshTicksFor(cargo.id)).toBe(freshTicks);
      expect(spoilTicksFor(cargo.id)).toBe(spoilTicks);
      expect(cargoValueFactor(cargo.id, 0)).toBe(1);
      expect(cargoValueFactor(cargo.id, freshTicks)).toBe(1);
      expect(cargoValueFactor(cargo.id, spoilTicks)).toBe(0);
      expect(cargoValueFactor(cargo.id, spoilTicks + 500)).toBe(0);

      // Each full day of age follows the catalog profile, from fresh to spoil.
      let previous = 1;
      for (let day = 0; day <= profile.spoilDays; day++) {
        const factor = cargoValueFactor(cargo.id, day * TICKS_PER_DAY);
        const expected = Math.min(1, Math.max(0, 1 - profile.decayPerDay * (day - profile.freshDays)));
        expect(factor).toBeCloseTo(expected, 10);
        expect(factor).toBeLessThanOrEqual(previous + 1e-12);
        if (day > profile.freshDays) expect(factor).toBeLessThan(previous);
        previous = factor;
      }
      // One game day after freshDays the value is down by decayPerDay of full value.
      expect(cargoValueFactor(cargo.id, freshTicks + TICKS_PER_DAY)).toBeCloseTo(
        1 - profile.decayPerDay,
        10,
      );
      // The last tick before the spoil day still has value.
      expect(cargoValueFactor(cargo.id, spoilTicks - 1)).toBeGreaterThan(0);
      expect(isLotSpoiled({ cargoId: cargo.id, ageTicks: spoilTicks - 1 })).toBe(false);
      expect(isLotSpoiled({ cargoId: cargo.id, ageTicks: spoilTicks })).toBe(true);
      expect(ticksUntilSpoiled({ cargoId: cargo.id, ageTicks: 0 })).toBe(spoilTicks);
      expect(ticksUntilSpoiled({ cargoId: cargo.id, ageTicks: spoilTicks - 1 })).toBe(1);
      expect(ticksUntilSpoiled({ cargoId: cargo.id, ageTicks: spoilTicks })).toBe(0);
      expect(ticksUntilSpoiled({ cargoId: cargo.id, ageTicks: spoilTicks + 40 })).toBe(0);
    }

    // Named profiles reach zero value exactly on their spoil day.
    const profiles: CargoAgeProfile[] = Object.values(CARGO_AGE_PROFILES);
    expect(profiles.length).toBe(5);
    for (const profile of profiles) {
      expect(valueFactorAtDays(profile, 0)).toBe(1);
      expect(valueFactorAtDays(profile, profile.freshDays)).toBe(1);
      expect(valueFactorAtDays(profile, profile.spoilDays)).toBe(0);
      expect(valueFactorAtDays(profile, profile.spoilDays + 10)).toBe(0);
      expect(valueFactorAtDays(profile, profile.freshDays + 0.5)).toBeCloseTo(
        1 - profile.decayPerDay * 0.5,
        10,
      );
      expect(profile.freshDays + 1 / profile.decayPerDay).toBeLessThanOrEqual(
        profile.spoilDays + 1e-9,
      );
    }

    // Spot checks on each kind of profile.
    expect(cargoValueFactor('grain', 600)).toBe(1);
    expect(cargoValueFactor('grain', 1600)).toBeCloseTo(0.5, 10);
    expect(cargoValueFactor('grain', 2599)).toBeGreaterThan(0);
    expect(cargoValueFactor('grain', 2600)).toBe(0);

    // CRG-026: bread stays fresh 4 days, decays 0.1 per day and spoils at 14 days.
    expect(cargoValueFactor('bread', 80)).toBe(1);
    expect(cargoValueFactor('bread', 100)).toBeCloseTo(0.9, 10);
    expect(cargoValueFactor('bread', 260)).toBeCloseTo(0.1, 10);
    expect(cargoValueFactor('bread', 279)).toBeCloseTo(0.005, 10);
    expect(cargoValueFactor('bread', 280)).toBe(0);
    expect(lotUnitValue({ cargoId: 'bread', ageTicks: 0 })).toBeCloseTo(3.15, 10);
    expect(lotUnitValue({ cargoId: 'bread', ageTicks: 100 })).toBeCloseTo(3.15 * 0.9, 10);

    // CRG-026: milk stays fresh 3 days, decays 0.1 per day and spoils at 13 days.
    expect(cargoValueFactor('milk', 60)).toBe(1);
    expect(cargoValueFactor('milk', 80)).toBeCloseTo(0.9, 10);
    expect(cargoValueFactor('milk', 240)).toBeCloseTo(0.1, 10);
    expect(cargoValueFactor('milk', 259)).toBeCloseTo(0.005, 10);
    expect(cargoValueFactor('milk', 260)).toBe(0);
    expect(lotUnitValue({ cargoId: 'milk', ageTicks: 80 })).toBeCloseTo(1.8 * 0.9, 10);

    expect(cargoValueFactor('medicine', 200)).toBe(1);
    expect(cargoValueFactor('medicine', 300)).toBeCloseTo(0.5, 10);
    expect(cargoValueFactor('medicine', 400)).toBe(0);

    expect(cargoValueFactor('mail', 100)).toBe(1);
    expect(cargoValueFactor('mail', 200)).toBeCloseTo(0.75, 10);
    expect(cargoValueFactor('mail', 500)).toBe(0);

    expect(lotValueFactor({ cargoId: 'furniture', ageTicks: 0 })).toBe(1);
    expect(ageDays(60)).toBe(3);
    expect(ageDays(0)).toBe(0);

    // Pay rate comes from the live cargo data and scales with freshness.
    for (const cargo of SIM_CARGO_TYPES) {
      expect(lotUnitValue({ cargoId: cargo.id, ageTicks: 0 })).toBeCloseTo(
        getSimCargo(cargo.id).payRatePerUnitPerTile,
        10,
      );
    }

    // Bad input fails clearly.
    expectThrows(() => valueFactorAtDays(CARGO_AGE_PROFILES.dry, -1));
    expectThrows(() => valueFactorAtDays(CARGO_AGE_PROFILES.dry, Number.NaN));
    expectThrows(() => valueFactorAtDays(CARGO_AGE_PROFILES.dry, Number.POSITIVE_INFINITY));
    expectThrows(() => cargoValueFactor('bread', -1));
    expectThrows(() => cargoValueFactor('bread', 1.5));
    expectThrows(() => cargoValueFactor('not_a_cargo', 0), /Unknown Stage 1 cargo/);
    expectThrows(() => lotValueFactor({ cargoId: 'not_a_cargo', ageTicks: 0 }));
    expectThrows(() => lotUnitValue({ cargoId: 'bread', ageTicks: -20 }));
    expectThrows(() => ageDays(-1));
    expectThrows(() => ageDays(2.5));
    expectThrows(() => freshTicksFor('not_a_cargo'));
    expectThrows(() => spoilTicksFor('not_a_cargo'));
    expectThrows(() => isLotSpoiled({ cargoId: 'milk', ageTicks: -1 }));
    expectThrows(() => ticksUntilSpoiled({ cargoId: 'milk', ageTicks: 1.5 }));
  });

  test('lots age tick by tick, keep their fields and spoil on time', () => {
    const milk = makeLot({
      id: 7,
      cargoId: 'milk',
      amount: 5,
      ageTicks: 0,
      sourceId: 3,
      stopId: 11,
      ownerCompanyId: null,
    });

    const same = ageLot(milk, 0);
    expect(same).toEqual(milk);
    expect(same).not.toBe(milk);

    const fresh = ageLot(milk, 20);
    expect(fresh).toEqual({ ...milk, ageTicks: 20 });
    expect(milk.ageTicks).toBe(0);
    expect(fresh?.ageTicks).toBe(20);

    const oneDayLate = ageLot(milk, 80);
    expect(oneDayLate?.ageTicks).toBe(80);
    expect(lotValueFactor(oneDayLate!)).toBeCloseTo(0.9, 10);
    expect(lotUnitValue(oneDayLate!)).toBeCloseTo(1.8 * 0.9, 10);

    const lastFreshTick = ageLot(milk, 259);
    expect(lastFreshTick).not.toBeNull();
    expect(lastFreshTick?.ageTicks).toBe(259);
    expect(lotValueFactor(lastFreshTick!)).toBeGreaterThan(0);
    expect(lotValueFactor(lastFreshTick!)).toBeCloseTo(0.005, 10);

    // Spoil day removes the lot at 13 days.
    expect(ageLot(milk, 260)).toBeNull();
    expect(ageLot(milk, 500)).toBeNull();
    expect(ageLot({ ...milk, ageTicks: 240 }, 20)).toBeNull();
    expect(ageLot({ ...milk, ageTicks: 240 }, 19)?.ageTicks).toBe(259);

    // Bread has a 14-day life.
    const bread = makeLot({ id: 8, cargoId: 'bread', amount: 2, ageTicks: 279 });
    expect(ageLot(bread, 0)?.ageTicks).toBe(279);
    expect(ageLot(bread, 1)).toBeNull();
    expect(isLotSpoiled({ cargoId: 'bread', ageTicks: 279 })).toBe(false);
    expect(isLotSpoiled({ cargoId: 'bread', ageTicks: 280 })).toBe(true);

    // Lots keep source, stop, owner, amount and id through aging.
    const owned = makeLot({
      id: 9,
      cargoId: 'flour',
      amount: 12,
      ageTicks: 30,
      sourceId: null,
      stopId: null,
      ownerCompanyId: 2,
    });
    expect(ageLot(owned, 15)).toEqual({ ...owned, ageTicks: 45 });

    // Dry cargo keeps value for a long time.
    expect(isLotSpoiled({ cargoId: 'grain', ageTicks: 2599 })).toBe(false);
    expect(isLotSpoiled({ cargoId: 'grain', ageTicks: 2600 })).toBe(true);
    expect(ticksUntilSpoiled(milk)).toBe(260);

    // Bad lots and bad ticks fail clearly.
    expectThrows(() => ageLot(milk, -1));
    expectThrows(() => ageLot(milk, 0.5));
    expectThrows(() => ageLot(milk, Number.NaN));
    expectThrows(() => ageLot({ ...milk, cargoId: 'not_a_cargo' }, 1), /unknown cargo/);
    expectThrows(() => ageLot({ ...milk, amount: 0 }, 1), /amount/);
    expectThrows(() => ageLot({ ...milk, amount: 2.5 }, 1), /amount/);
    expectThrows(() => ageLot({ ...milk, ageTicks: -1 }, 1), /ageTicks/);
    expectThrows(() => ageLot({ ...milk, ageTicks: 1.5 }, 1), /ageTicks/);
    expectThrows(() => ageLot({ ...milk, id: 0 }, 1), /id/);
    expectThrows(() => ageLot({ ...milk, sourceId: 0 }, 1), /sourceId/);
    expectThrows(() => ageLot({ ...milk, stopId: -2 }, 1), /stopId/);
    expectThrows(() => ageLot({ ...milk, ownerCompanyId: 1.5 }, 1), /ownerCompanyId/);
    expectThrows(() => ageLot(null as unknown as CargoLot, 1), /must be an object/);

    // ageLots ages all lots, removes spoiled ones and sorts by id.
    const lots: CargoLot[] = [
      makeLot({ id: 6, cargoId: 'milk', amount: 2, ageTicks: 80 }),
      makeLot({ id: 2, cargoId: 'grain', amount: 7, ageTicks: 100 }),
      makeLot({ id: 4, cargoId: 'bread', amount: 1, ageTicks: 139 }),
      makeLot({ id: 1, cargoId: 'mail', amount: 3, ageTicks: 480 }),
    ];
    const before = JSON.parse(JSON.stringify(lots));
    const aged10 = ageLots(lots, 10);
    expect(aged10.map((lot) => lot.id)).toEqual([1, 2, 4, 6]);
    expect(aged10.map((lot) => lot.ageTicks)).toEqual([490, 110, 149, 90]);
    expect(aged10.find((lot) => lot.id === 1)?.amount).toBe(3);
    expect(lots).toEqual(before);

    const aged20 = ageLots(lots, 20);
    expect(aged20.map((lot) => lot.id)).toEqual([2, 4, 6]);
    expect(aged20.map((lot) => lot.ageTicks)).toEqual([120, 159, 100]);

    expect(ageLots([], 10)).toEqual([]);
    expectThrows(() => ageLots(lots, -1));
    expectThrows(() => ageLots(lots, 0.5));
    expectThrows(() => ageLots(null as unknown as CargoLot[], 1), /must be a list/);
    expectThrows(() => ageLots([makeLot({ id: 1, cargoId: 'nope' })], 1));

    // Every live cargo survives to the last tick before its spoil day, then is removed.
    const almostSpoiled = SIM_CARGO_TYPES.map((cargo, index) =>
      makeLot({
        id: index + 1,
        cargoId: cargo.id,
        amount: 1,
        ageTicks: spoilTicksFor(cargo.id) - 1,
      }),
    );
    expect(almostSpoiled.length).toBe(19);
    for (const lot of almostSpoiled) {
      const next = ageLot(lot, 1);
      expect(next).toBeNull();
    }
    expect(ageLots(almostSpoiled, 0).length).toBe(19);
    expect(ageLots(almostSpoiled, 1)).toEqual([]);
  });

  test('mergeLots combines matching piles deterministically', () => {
    const a = makeLot({ id: 8, amount: 4, ageTicks: 20 });
    const b = makeLot({ id: 3, amount: 2, ageTicks: 20 });
    const expectedMerged = makeLot({ id: 3, amount: 6, ageTicks: 20 });
    expect(mergeLots([a, b])).toEqual([expectedMerged]);
    expect(mergeLots([b, a])).toEqual([expectedMerged]);
    expect(mergeLots(mergeLots([a, b]))).toEqual([expectedMerged]);

    const threeWay = mergeLots([
      makeLot({ id: 9, amount: 1, ageTicks: 20 }),
      makeLot({ id: 4, amount: 2, ageTicks: 20 }),
      makeLot({ id: 7, amount: 3, ageTicks: 20 }),
    ]);
    expect(threeWay).toEqual([makeLot({ id: 4, amount: 6, ageTicks: 20 })]);

    // Each identity field keeps its own pile; only equal piles merge.
    const base = makeLot({ id: 20, amount: 5, ageTicks: 20 });
    const lots: CargoLot[] = [
      base,
      makeLot({ id: 21, cargoId: 'flour', amount: 5, ageTicks: 20 }),
      makeLot({ id: 22, amount: 5, ageTicks: 21 }),
      makeLot({ id: 23, amount: 5, ageTicks: 20, sourceId: 4 }),
      makeLot({ id: 24, amount: 5, ageTicks: 20, stopId: 12 }),
      makeLot({ id: 25, amount: 5, ageTicks: 20, ownerCompanyId: 1 }),
      makeLot({ id: 26, amount: 5, ageTicks: 20 }), // same as base: merges into id 20
      makeLot({ id: 27, amount: 3, ageTicks: 0, sourceId: null, stopId: null, ownerCompanyId: null }),
      makeLot({ id: 28, amount: 4, ageTicks: 0, sourceId: null, stopId: null, ownerCompanyId: null }),
      // Spoiled grain (130 days = 2600 ticks): removed.
      makeLot({ id: 29, amount: 9, ageTicks: 2600 }),
    ];
    const before = JSON.parse(JSON.stringify(lots));
    const merged = mergeLots(lots);
    expect(merged.map((lot) => lot.id)).toEqual([20, 21, 22, 23, 24, 25, 27]);
    expect(merged.find((lot) => lot.id === 20)?.amount).toBe(10);
    expect(merged.find((lot) => lot.id === 20)?.ageTicks).toBe(20);
    expect(merged.find((lot) => lot.id === 20)?.cargoId).toBe('grain');
    expect(merged.find((lot) => lot.id === 27)?.amount).toBe(7);
    expect(merged.find((lot) => lot.id === 21)?.amount).toBe(5);
    expect(merged.find((lot) => lot.id === 22)?.amount).toBe(5);
    expect(merged.find((lot) => lot.id === 23)?.amount).toBe(5);
    expect(merged.find((lot) => lot.id === 24)?.amount).toBe(5);
    expect(merged.find((lot) => lot.id === 25)?.amount).toBe(5);
    // Input order does not change the result.
    expect(mergeLots(shuffled(lots))).toEqual(merged);
    expect(mergeLots(mergeLots(lots))).toEqual(merged);
    expect(lots).toEqual(before);

    // The merged lot keeps the same freshness as its piles.
    expect(lotValueFactor(merged[0])).toBe(lotValueFactor(base));

    expect(mergeLots([])).toEqual([]);
    expect(mergeLots([makeLot({ id: 1, ageTicks: 2600 }), makeLot({ id: 2, ageTicks: 3000 })])).toEqual(
      [],
    );

    // addLot merges matching cargo at the same age, keeps other ages as new piles.
    const store = [
      makeLot({ id: 2, amount: 4, ageTicks: 0 }),
      makeLot({ id: 4, cargoId: 'milk', amount: 1, ageTicks: 60 }),
    ];
    const storeBefore = JSON.parse(JSON.stringify(store));
    const withSameKey = addLot(store, makeLot({ id: 9, amount: 6, ageTicks: 0 }));
    expect(withSameKey.map((lot) => lot.id)).toEqual([2, 4]);
    expect(withSameKey.find((lot) => lot.id === 2)?.amount).toBe(10);
    expect(store).toEqual(storeBefore);

    const withNewAge = addLot(store, makeLot({ id: 10, amount: 3, ageTicks: 20 }));
    expect(withNewAge.map((lot) => lot.id)).toEqual([2, 4, 10]);
    expect(withNewAge.find((lot) => lot.id === 2)?.amount).toBe(4);
    expect(withNewAge.find((lot) => lot.id === 10)?.amount).toBe(3);

    const withSpoiled = addLot(store, makeLot({ id: 11, ageTicks: 2600 }));
    expect(withSpoiled.map((lot) => lot.id)).toEqual([2, 4]);
    const fromSpoiledStore = addLot(
      [makeLot({ id: 1, ageTicks: 2600 }), makeLot({ id: 2, amount: 2, ageTicks: 0 })],
      makeLot({ id: 5, amount: 3, ageTicks: 0 }),
    );
    expect(fromSpoiledStore.map((lot) => lot.id)).toEqual([2]);
    expect(fromSpoiledStore[0].amount).toBe(5);

    // Duplicate ids and bad lots fail clearly.
    expectThrows(
      () => mergeLots([makeLot({ id: 5, ageTicks: 0 }), makeLot({ id: 5, ageTicks: 20 })]),
      /Cargo lot id 5 is repeated/,
    );
    expectThrows(() => mergeLots(null as unknown as CargoLot[]), /must be a list/);
    expectThrows(() => mergeLots([null as unknown as CargoLot]), /must be an object/);
    expectThrows(() => mergeLots([makeLot({ id: 1, cargoId: 'nope' })]), /unknown cargo/);
    expectThrows(() => mergeLots([makeLot({ id: 1, amount: 0 })]), /amount/);
    expectThrows(() => mergeLots([makeLot({ id: 1, amount: 1.5 })]), /amount/);
    expectThrows(() => mergeLots([makeLot({ id: 1, ageTicks: -1 })]), /ageTicks/);
    expectThrows(() => mergeLots([makeLot({ id: 1, ageTicks: 1.5 })]), /ageTicks/);
    expectThrows(() => mergeLots([makeLot({ id: 0 })]), /id/);
    expectThrows(() => mergeLots([makeLot({ id: 1, sourceId: 0 })]), /sourceId/);
    expectThrows(() => mergeLots([makeLot({ id: 1, stopId: 0 })]), /stopId/);
    expectThrows(() => mergeLots([makeLot({ id: 1, ownerCompanyId: -1 })]), /ownerCompanyId/);
    expectThrows(() => addLot(null as unknown as CargoLot[], makeLot({ id: 1 })), /must be a list/);
  });

  test('saveLots and loadLots round-trip, merge and reject bad data', () => {
    expect(LOTS_SAVE_VERSION).toBe(1);
    const lots: CargoLot[] = [
      makeLot({ id: 3, cargoId: 'grain', amount: 4, ageTicks: 0, sourceId: 2, stopId: 5 }),
      makeLot({ id: 9, cargoId: 'grain', amount: 6, ageTicks: 0, sourceId: 2, stopId: 5 }),
      makeLot({ id: 4, cargoId: 'bread', amount: 2, ageTicks: 60, sourceId: 7, stopId: 5 }),
      makeLot({
        id: 5,
        cargoId: 'milk',
        amount: 3,
        ageTicks: 30,
        sourceId: null,
        stopId: 8,
        ownerCompanyId: 2,
      }),
      makeLot({
        id: 1,
        cargoId: 'flour',
        amount: 9,
        ageTicks: 100,
        sourceId: 1,
        stopId: null,
        ownerCompanyId: null,
      }),
      makeLot({ id: 6, cargoId: 'bread', amount: 2, ageTicks: 280 }), // spoiled
    ];
    const lotsBefore = JSON.parse(JSON.stringify(lots));
    const saved = saveLots(lots);
    expect(saved.version).toBe(1);
    expect(saved.lots.map((lot) => lot.id)).toEqual([1, 3, 4, 5]);
    expect(saved.lots.find((lot) => lot.id === 3)?.amount).toBe(10);
    expect(saved.lots.find((lot) => lot.id === 4)?.ageTicks).toBe(60);
    expect(saved.lots.find((lot) => lot.id === 5)).toEqual(lots[3]);
    expect(saved.lots.find((lot) => lot.id === 1)).toEqual(lots[4]);
    expect(saved.lots.some((lot) => lot.id === 6)).toBe(false);
    expect(lots).toEqual(lotsBefore);

    // Snapshot is plain JSON data and does not share lot objects with the input.
    expect(JSON.parse(JSON.stringify(saved))).toEqual(saved);
    const savedCopy = JSON.parse(JSON.stringify(saved));
    saved.lots[0].amount = 999;
    expect(lots[4].amount).toBe(9);
    expect(lots).toEqual(lotsBefore);

    const loaded = loadLots(savedCopy);
    expect(loaded).toEqual(saveLots(lots).lots);
    expect(loaded.map((lot) => lot.id)).toEqual([1, 3, 4, 5]);
    expect(loaded.find((lot) => lot.id === 3)?.amount).toBe(10);
    expect(loaded.find((lot) => lot.id === 5)?.ownerCompanyId).toBe(2);
    expect(loaded.find((lot) => lot.id === 5)?.stopId).toBe(8);
    expect(loaded.find((lot) => lot.id === 1)?.stopId).toBeNull();
    // Loading does not share objects with its input.
    loaded[0].amount = 42;
    expect(savedCopy.lots.find((lot: CargoLot) => lot.id === 1).amount).toBe(9);
    // Save after load yields the same snapshot.
    expect(saveLots(loaded).version).toBe(LOTS_SAVE_VERSION);

    // Load normalizes a dirty snapshot: merges matching piles, drops spoiled lots, sorts by id.
    const dirty = {
      version: 1,
      lots: [
        makeLot({ id: 8, cargoId: 'grain', amount: 2, ageTicks: 20, sourceId: 2, stopId: 5 }),
        makeLot({ id: 5, cargoId: 'bread', amount: 1, ageTicks: 280 }),
        makeLot({ id: 3, cargoId: 'grain', amount: 4, ageTicks: 20, sourceId: 2, stopId: 5 }),
        makeLot({ id: 6, cargoId: 'milk', amount: 2, ageTicks: 20, sourceId: 2, stopId: 5 }),
        makeLot({ id: 7, cargoId: 'grain', amount: 1, ageTicks: 21, sourceId: 2, stopId: 5 }),
      ],
    };
    const dirtyBefore = JSON.parse(JSON.stringify(dirty));
    const normalized = loadLots(dirty);
    expect(normalized.map((lot) => lot.id)).toEqual([3, 6, 7]);
    expect(normalized.find((lot) => lot.id === 3)?.amount).toBe(6);
    expect(normalized.find((lot) => lot.id === 7)?.amount).toBe(1);
    expect(dirty).toEqual(dirtyBefore);
    expect(saveLots(normalized)).toEqual({ version: 1, lots: normalized });

    // Every live cargo round-trips through JSON with its age and owner fields.
    const allCargos = SIM_CARGO_TYPES.map((cargo, index) =>
      makeLot({
        id: index + 1,
        cargoId: cargo.id,
        amount: index + 1,
        ageTicks: freshTicksFor(cargo.id) + index,
        sourceId: index % 2 === 0 ? null : index + 1,
        stopId: index % 3 === 0 ? null : 20 + index,
        ownerCompanyId: index % 4 === 0 ? 1 : null,
      }),
    );
    const allSaved = JSON.parse(JSON.stringify(saveLots(allCargos)));
    const allLoaded = loadLots(allSaved);
    expect(allLoaded).toEqual(allCargos);
    expect(allLoaded.length).toBe(19);
    for (const lot of allLoaded) {
      expect(lotUnitValue(lot)).toBeGreaterThan(0);
    }

    // Loading accepts an empty store.
    expect(loadLots({ version: 1, lots: [] })).toEqual([]);
    expect(loadLots(saveLots([]))).toEqual([]);

    // Bad save data fails clearly.
    expectThrows(() => loadLots(null), /must be an object/);
    expectThrows(() => loadLots('lots'), /must be an object/);
    expectThrows(() => loadLots([]), /must be an object/);
    expectThrows(() => loadLots({ version: 2, lots: [] }), /Unsupported cargo lot save version: 2/);
    expectThrows(() => loadLots({ version: '1', lots: [] }), /Unsupported cargo lot save version/);
    expectThrows(() => loadLots({ lots: [] }), /Unsupported cargo lot save version/);
    expectThrows(() => loadLots({ version: 1 }), /lots list/);
    expectThrows(() => loadLots({ version: 1, lots: 'x' }), /lots list/);
    expectThrows(() => loadLots({ version: 1, lots: [null] }), /Cargo lot 0 must be an object/);
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 0 })] }),
      /Cargo lot 0 id/,
    );
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 1, cargoId: 'nope' })] }),
      /Cargo lot 0 has unknown cargo: nope/,
    );
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 1, amount: 0 })] }),
      /Cargo lot 0 amount/,
    );
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 1, ageTicks: -1 })] }),
      /Cargo lot 0 ageTicks/,
    );
    const missingSource: Record<string, unknown> = { ...makeLot({ id: 1 }) };
    delete missingSource.sourceId;
    expectThrows(
      () => loadLots({ version: 1, lots: [missingSource] }),
      /Cargo lot 0 sourceId/,
    );
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 1, stopId: 0 })] }),
      /Cargo lot 0 stopId/,
    );
    expectThrows(
      () => loadLots({ version: 1, lots: [makeLot({ id: 1, ownerCompanyId: 0 })] }),
      /Cargo lot 0 ownerCompanyId/,
    );
    expectThrows(
      () =>
        loadLots({
          version: 1,
          lots: [makeLot({ id: 7, ageTicks: 0 }), makeLot({ id: 7, ageTicks: 20 })],
        }),
      /Cargo lot 1 repeats id 7 from cargo lot 0/,
    );

    // The module stays plain TypeScript with no Three.js import.
    const source = readFileSync(
      path.join(import.meta.dir, '..', '..', 'src', 'sim', 'cargo', 'lots.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).not.toMatch(/from\s+['"].*three/i);
  });
});
