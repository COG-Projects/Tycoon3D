import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Orientation } from '../../src/data/orientation';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import {
  findStopHubs,
  type CatchmentWorld,
  type StopHub,
} from '../../src/sim/cargo/catchment';
import {
  RATING_LABELS,
  RATING_RULES,
  RATING_WINDOW_TICKS,
  createStationRatingState,
  hubRating,
  ratingLabel,
  recordStationVisit,
  stationRating,
  supplyMultiplier,
  waitingCargoAgeScore,
  type StationRatingState,
} from '../../src/sim/cargo/rating';
import { getEffectiveReliability } from '../../src/sim/fleet/stats';
import type { CargoLot, Stop, StopKind } from '../../src/sim/fleet/types';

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

function makeWorld(size: number): CatchmentWorld {
  return { mapSize: size, roads: new Array<boolean>(size * size).fill(false) };
}

function makeStop(
  id: number,
  tile: { x: number; y: number },
  kind: StopKind = 'truck_stop',
): Stop {
  return {
    id,
    kind,
    name: `Stop ${id}`,
    tile,
    orientation: 0 as Orientation,
    tiles: [{ x: tile.x, y: tile.y }],
    bays: 1,
    industryId: null,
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

describe('CRG-009 station rating and service quality', () => {
  test('service history uses a 20-day window and stays bounded', () => {
    expect(RATING_RULES.windowDays).toBe(20);
    expect(RATING_RULES.targetVisits).toBe(8);
    expect(RATING_WINDOW_TICKS).toBe(400);
    expect(RATING_RULES.frequencyWeight + RATING_RULES.reliabilityWeight + RATING_RULES.cargoAgeWeight).toBeCloseTo(1, 12);

    const state = createStationRatingState(5);
    expect(state).toEqual({ stopId: 5, visits: [] });
    const first = recordStationVisit(state, 0, 0.8);
    expect(first).toEqual({ tick: 0, reliability: 0.8 });
    expect(first).not.toBe(state.visits[0]);
    recordStationVisit(state, 100, 1);
    expect(state.visits.map((visit) => visit.tick)).toEqual([0, 100]);

    // At tick 399 both visits are still inside the window.
    const at399 = stationRating(state, 399, []);
    expect(at399.visitsInWindow).toBe(2);
    expect(at399.frequencyScore).toBe(0.25);
    expect(at399.reliabilityScore).toBeCloseTo(0.9, 10);
    expect(at399.rating).toBe(63);
    expect(at399.label).toBe('good');
    expect(at399.supplyMultiplier).toBe(1.13);

    // At tick 400 the visit at tick 0 is exactly 20 days old and drops out.
    const at400 = stationRating(state, 400, []);
    expect(at400.visitsInWindow).toBe(1);
    expect(at400.frequencyScore).toBe(0.125);
    expect(at400.reliabilityScore).toBe(1);
    expect(at400.rating).toBe(61);
    expect(at400.label).toBe('good');
    expect(at400.supplyMultiplier).toBe(1.11);

    // Recording a visit prunes history outside the window.
    recordStationVisit(state, 400, 0.9);
    expect(state.visits.map((visit) => visit.tick)).toEqual([100, 400]);
    recordStationVisit(state, 500, 0.7);
    expect(state.visits.map((visit) => visit.tick)).toEqual([400, 500]);
    recordStationVisit(state, 900, 0.6);
    expect(state.visits.map((visit) => visit.tick)).toEqual([900]);

    // Rating does not change the stored visits.
    const snapshot = JSON.parse(JSON.stringify(state));
    const at900 = stationRating(state, 900, []);
    expect(at900.visitsInWindow).toBe(1);
    expect(at900.reliabilityScore).toBeCloseTo(0.6, 10);
    expect(state).toEqual(snapshot);

    // Zero ticks later, the same age counts; two visits on one tick both count.
    const multi = createStationRatingState(6);
    recordStationVisit(multi, 50, 0.5);
    recordStationVisit(multi, 50, 0.9);
    expect(multi.visits.length).toBe(2);
    const multiRating = stationRating(multi, 50, []);
    expect(multiRating.visitsInWindow).toBe(2);
    expect(multiRating.frequencyScore).toBe(0.25);
    expect(multiRating.reliabilityScore).toBeCloseTo(0.7, 10);
    expect(multiRating.cargoAgeScore).toBe(1);
    expect(multiRating.rating).toBe(57);
    expect(multiRating.label).toBe('fair');
    expect(multiRating.supplyMultiplier).toBe(1.07);
  });

  test('good, poor and recovering service move the rating and supply', () => {
    const freshCargo: CargoLot[] = [
      makeLot({ id: 1, cargoId: 'bread', amount: 4, ageTicks: 10, sourceId: 3, stopId: 1 }),
      makeLot({ id: 2, cargoId: 'milk', amount: 2, ageTicks: 20, sourceId: 4, stopId: 1 }),
    ];
    const oldCargo: CargoLot[] = [
      makeLot({ id: 10, cargoId: 'bread', amount: 5, ageTicks: 279, sourceId: 3, stopId: 3 }),
    ];

    // Good service: 8 reliable visits in the window and fresh cargo waiting.
    const good = createStationRatingState(1);
    for (let i = 0; i < 8; i++) recordStationVisit(good, 100 + i * 10, 1);
    const goodRating = stationRating(good, 170, freshCargo);
    expect(goodRating.tick).toBe(170);
    expect(goodRating.visitsInWindow).toBe(8);
    expect(goodRating.frequencyScore).toBe(1);
    expect(goodRating.reliabilityScore).toBe(1);
    expect(goodRating.cargoAgeScore).toBe(1);
    expect(goodRating.waitingAmount).toBe(6);
    expect(goodRating.rating).toBe(100);
    expect(goodRating.label).toBe('excellent');
    expect(goodRating.supplyMultiplier).toBe(1.5);
    expect(goodRating).toEqual(JSON.parse(JSON.stringify(goodRating)));

    // Solid service: 3 reliable visits and fresh cargo.
    const solid = createStationRatingState(2);
    recordStationVisit(solid, 10, 0.9);
    recordStationVisit(solid, 20, 0.9);
    recordStationVisit(solid, 30, 0.9);
    const solidRating = stationRating(solid, 40, freshCargo);
    expect(solidRating.visitsInWindow).toBe(3);
    expect(solidRating.frequencyScore).toBe(0.375);
    expect(solidRating.reliabilityScore).toBeCloseTo(0.9, 10);
    expect(solidRating.rating).toBe(69);
    expect(solidRating.label).toBe('good');
    expect(solidRating.supplyMultiplier).toBe(1.19);

    // Poor service: one weak visit and old cargo about to spoil.
    const poor = createStationRatingState(3);
    recordStationVisit(poor, 500, 0.4);
    const poorRating = stationRating(poor, 500, oldCargo);
    expect(poorRating.visitsInWindow).toBe(1);
    expect(poorRating.frequencyScore).toBe(0.125);
    expect(poorRating.reliabilityScore).toBeCloseTo(0.4, 10);
    expect(poorRating.cargoAgeScore).toBeCloseTo(0.005, 10);
    expect(poorRating.waitingAmount).toBe(5);
    expect(poorRating.rating).toBe(18);
    expect(poorRating.label).toBe('poor');
    expect(poorRating.supplyMultiplier).toBe(0.68);
    expect(supplyMultiplier(poorRating.rating)).toBe(poorRating.supplyMultiplier);
    expect(solidRating.rating).toBeGreaterThan(poorRating.rating);
    expect(goodRating.rating).toBeGreaterThan(solidRating.rating);

    // Recovering service: 7 more reliable visits and fresh cargo raise the same stop.
    for (let i = 0; i < 7; i++) recordStationVisit(poor, 510 + i * 10, 0.95);
    expect(poor.visits.length).toBe(8);
    const recovered = stationRating(poor, 570, freshCargo);
    expect(recovered.visitsInWindow).toBe(8);
    expect(recovered.frequencyScore).toBe(1);
    expect(recovered.reliabilityScore).toBeCloseTo(0.88125, 10);
    expect(recovered.cargoAgeScore).toBe(1);
    expect(recovered.rating).toBe(96);
    expect(recovered.label).toBe('excellent');
    expect(recovered.supplyMultiplier).toBe(1.46);
    expect(recovered.rating).toBeGreaterThan(poorRating.rating);
    expect(recovered.supplyMultiplier).toBeGreaterThan(poorRating.supplyMultiplier);

    // The same good visits cannot hide old cargo that keeps waiting.
    const oldCargoRating = stationRating(poor, 570, oldCargo);
    expect(oldCargoRating.visitsInWindow).toBe(8);
    expect(oldCargoRating.cargoAgeScore).toBeCloseTo(0.005, 10);
    expect(oldCargoRating.rating).toBeLessThan(recovered.rating);
    expect(oldCargoRating.rating).toBeGreaterThan(poorRating.rating);
    expect(oldCargoRating.rating).toBe(72);
    expect(oldCargoRating.label).toBe('good');
    expect(oldCargoRating.supplyMultiplier).toBe(1.22);

    // Service stops: 20 days after the last visit the rating falls back to poor.
    const stale = stationRating(poor, 970, oldCargo);
    expect(stale.visitsInWindow).toBe(0);
    expect(stale.frequencyScore).toBe(0);
    expect(stale.reliabilityScore).toBe(0);
    expect(stale.cargoAgeScore).toBeCloseTo(0.005, 10);
    expect(stale.rating).toBe(0);
    expect(stale.label).toBe('poor');
    expect(stale.supplyMultiplier).toBe(0.5);

    // One fresh reliable visit and fresh cargo start the recovery at once.
    recordStationVisit(poor, 980, 1);
    expect(poor.visits.map((visit) => visit.tick)).toEqual([980]);
    const restarting = stationRating(poor, 980, freshCargo);
    expect(restarting.visitsInWindow).toBe(1);
    expect(restarting.frequencyScore).toBe(0.125);
    expect(restarting.reliabilityScore).toBe(1);
    expect(restarting.cargoAgeScore).toBe(1);
    expect(restarting.rating).toBe(61);
    expect(restarting.label).toBe('good');
    expect(restarting.supplyMultiplier).toBe(1.11);
    expect(restarting.rating).toBeGreaterThan(stale.rating);
    expect(restarting.rating).toBeLessThan(recovered.rating);
  });

  test('any stop kind can be rated and vehicle reliability comes from fleet stats', () => {
    const kinds: StopKind[] = ['truck_stop', 'rail_station', 'dock', 'airport'];
    const smallTruck = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
    if (!smallTruck) throw new Error('small_truck is missing from the Stage 1 roster');
    expect(smallTruck.reliability).toBe(0.9);
    const visitingReliability = getEffectiveReliability(smallTruck, 0.8);
    expect(visitingReliability).toBeCloseTo(0.72, 10);

    for (const [index, kind] of kinds.entries()) {
      const state = createStationRatingState(20 + index);
      expect(kind.length).toBeGreaterThan(0);
      recordStationVisit(state, 10, visitingReliability);
      const rating = stationRating(state, 20, []);
      expect(rating.visitsInWindow).toBe(1);
      expect(rating.frequencyScore).toBe(0.125);
      expect(rating.reliabilityScore).toBeCloseTo(0.72, 10);
      expect(rating.cargoAgeScore).toBe(1);
      expect(rating.waitingAmount).toBe(0);
      expect(rating.rating).toBe(52);
      expect(rating.label).toBe('fair');
      expect(rating.supplyMultiplier).toBe(1.02);
    }

    // Low condition lowers effective reliability and the rating.
    const worn = createStationRatingState(30);
    recordStationVisit(worn, 10, getEffectiveReliability(smallTruck, 0.2));
    const wornRating = stationRating(worn, 20, []);
    expect(wornRating.reliabilityScore).toBeCloseTo(0.18, 10);
    expect(wornRating.rating).toBeLessThan(52);
    expect(wornRating.rating).toBe(36);
    expect(wornRating.label).toBe('poor');
    expect(wornRating.supplyMultiplier).toBe(0.86);

    // With no visits, rating depends only on the age of waiting cargo.
    const freshOnly = stationRating(createStationRatingState(31), 20, [
      makeLot({ id: 1, cargoId: 'milk', amount: 2, ageTicks: 0 }),
    ]);
    expect(freshOnly.visitsInWindow).toBe(0);
    expect(freshOnly.rating).toBe(25);
    expect(freshOnly.label).toBe('poor');
    expect(freshOnly.supplyMultiplier).toBe(0.75);

    const oldOnly = stationRating(createStationRatingState(32), 20, [
      makeLot({ id: 2, cargoId: 'bread', amount: 2, ageTicks: 279 }),
    ]);
    expect(oldOnly.rating).toBe(0);
    expect(oldOnly.label).toBe('poor');
    expect(oldOnly.supplyMultiplier).toBe(0.5);
  });

  test('labels and supply multipliers cover the whole range', () => {
    expect(RATING_LABELS).toEqual({
      poor: 'Poor',
      fair: 'Fair',
      good: 'Good',
      excellent: 'Excellent',
    });
    expect(ratingLabel(100)).toBe('excellent');
    expect(ratingLabel(80)).toBe('excellent');
    expect(ratingLabel(79)).toBe('good');
    expect(ratingLabel(60)).toBe('good');
    expect(ratingLabel(59)).toBe('fair');
    expect(ratingLabel(40)).toBe('fair');
    expect(ratingLabel(39)).toBe('poor');
    expect(ratingLabel(0)).toBe('poor');

    expect(supplyMultiplier(0)).toBe(0.5);
    expect(supplyMultiplier(25)).toBe(0.75);
    expect(supplyMultiplier(50)).toBe(1);
    expect(supplyMultiplier(75)).toBe(1.25);
    expect(supplyMultiplier(80)).toBe(1.3);
    expect(supplyMultiplier(100)).toBe(1.5);
    // Out-of-range ratings are clamped.
    expect(supplyMultiplier(150)).toBe(1.5);
    expect(supplyMultiplier(-20)).toBe(0.5);
    expect(ratingLabel(150)).toBe('excellent');
    expect(ratingLabel(-20)).toBe('poor');

    // Rating affects supply: a 1.5 unit/day recipe makes 2.25/day at full rating,
    // 1.5/day at rating 50 and 0.75/day at rating 0.
    expect(1.5 * supplyMultiplier(100)).toBeCloseTo(2.25, 10);
    expect(1.5 * supplyMultiplier(50)).toBeCloseTo(1.5, 10);
    expect(1.5 * supplyMultiplier(0)).toBeCloseTo(0.75, 10);

    let previous = 0;
    for (let rating = 0; rating <= 100; rating++) {
      const multiplier = supplyMultiplier(rating);
      expect(multiplier).toBeGreaterThanOrEqual(previous);
      expect(multiplier).toBeGreaterThanOrEqual(0.5);
      expect(multiplier).toBeLessThanOrEqual(1.5);
      previous = multiplier;
    }
    expect(supplyMultiplier(100)).toBeGreaterThan(supplyMultiplier(50));
    expect(supplyMultiplier(50)).toBeGreaterThan(supplyMultiplier(0));

    expectThrows(() => ratingLabel(Number.NaN), /finite/);
    expectThrows(() => supplyMultiplier(Number.NaN), /finite/);
    expectThrows(() => supplyMultiplier(Number.POSITIVE_INFINITY), /finite/);
  });

  test('hub rating combines member stops and hub store lots', () => {
    const world = makeWorld(40);
    const truck = makeStop(11, { x: 5, y: 5 }, 'truck_stop');
    const rail = makeStop(12, { x: 8, y: 5 }, 'rail_station');
    const dock = makeStop(13, { x: 11, y: 5 }, 'dock');
    const lots: CargoLot[] = [
      makeLot({
        id: 1,
        cargoId: 'grain',
        amount: 4,
        ageTicks: 20,
        sourceId: 2,
        stopId: 11,
        ownerCompanyId: 1,
      }),
      makeLot({
        id: 2,
        cargoId: 'bread',
        amount: 2,
        ageTicks: 60,
        sourceId: 3,
        stopId: 12,
        ownerCompanyId: 1,
      }),
      makeLot({
        id: 3,
        cargoId: 'milk',
        amount: 5,
        ageTicks: 99,
        sourceId: 4,
        stopId: 13,
        ownerCompanyId: null,
      }),
    ];
    const hubs = findStopHubs([truck, rail, dock], world, lots);
    expect(hubs.length).toBe(1);
    const hub: StopHub = hubs[0];
    expect(hub.stopIds).toEqual([11, 12, 13]);
    expect(hub.kinds).toEqual(['truck_stop', 'rail_station', 'dock']);
    expect(hub.storeLots.map((lot) => lot.id)).toEqual([1, 2]);

    const states: StationRatingState[] = [
      createStationRatingState(11),
      createStationRatingState(12),
      createStationRatingState(13),
      createStationRatingState(99),
    ];
    recordStationVisit(states[0], 100, 0.8);
    recordStationVisit(states[0], 110, 0.8);
    recordStationVisit(states[1], 105, 1);
    recordStationVisit(states[1], 115, 1);
    recordStationVisit(states[1], 125, 1);
    recordStationVisit(states[2], 120, 0.5);
    // Visits at an unrelated stop do not count.
    for (let i = 0; i < 5; i++) recordStationVisit(states[3], 100 + i, 1);
    const at = 140;

    const rating = hubRating(hub, states, at);
    expect(rating.tick).toBe(at);
    expect(rating.visitsInWindow).toBe(6);
    expect(rating.frequencyScore).toBe(0.75);
    expect(rating.reliabilityScore).toBeCloseTo((2 * 0.8 + 3 * 1 + 0.5) / 6, 10);
    expect(rating.reliabilityScore).toBeCloseTo(0.85, 10);
    expect(rating.cargoAgeScore).toBeCloseTo(1, 10);
    expect(rating.waitingAmount).toBe(6);
    expect(rating.rating).toBe(84);
    expect(rating.label).toBe('excellent');
    expect(rating.supplyMultiplier).toBe(1.34);
    expect(rating).toEqual(JSON.parse(JSON.stringify(rating)));

    // One stop alone uses only its own visits and the lots passed for it.
    const truckOnly = stationRating(states[0], at, [lots[0]]);
    expect(truckOnly.visitsInWindow).toBe(2);
    expect(truckOnly.frequencyScore).toBe(0.25);
    expect(truckOnly.reliabilityScore).toBeCloseTo(0.8, 10);
    expect(truckOnly.cargoAgeScore).toBe(1);
    expect(truckOnly.waitingAmount).toBe(4);
    expect(truckOnly.rating).toBe(60);
    expect(truckOnly.label).toBe('good');
    expect(truckOnly.supplyMultiplier).toBe(1.1);
    expect(truckOnly.rating).toBeLessThan(rating.rating);

    // Public lots at hub stops are not hub store stock unless passed in.
    const withPublic = hubRating(hub, states, at, lots);
    expect(withPublic.waitingAmount).toBe(11);
    expect(withPublic.cargoAgeScore).toBeCloseTo((4 * 1 + 2 * 1 + 5 * 0.805) / 11, 10);
    expect(withPublic.rating).toBe(82);
    expect(withPublic.label).toBe('excellent');
    expect(withPublic.supplyMultiplier).toBe(1.32);
    expect(withPublic.rating).toBeLessThan(rating.rating);

    // Hub rating reads its inputs only and leaves them unchanged.
    const hubBefore = JSON.parse(JSON.stringify(hub));
    const statesBefore = JSON.parse(JSON.stringify(states));
    hubRating(hub, states, at);
    expect(hub).toEqual(hubBefore);
    expect(states).toEqual(statesBefore);

    // No service and no hub store stock: only the empty cargo-age part scores.
    const empty = hubRating(hub, [], at, []);
    expect(empty.rating).toBe(25);
    expect(empty.label).toBe('poor');
    expect(empty.visitsInWindow).toBe(0);
    expect(empty.reliabilityScore).toBe(0);
    expect(empty.cargoAgeScore).toBe(1);
    expect(empty.waitingAmount).toBe(0);
    expect(empty.supplyMultiplier).toBe(0.75);

    // Stale hub service drops the rating even while hub store cargo is still usable.
    const stale = hubRating(hub, states, 640);
    expect(stale.visitsInWindow).toBe(0);
    expect(stale.cargoAgeScore).toBeCloseTo(1, 10);
    expect(stale.rating).toBe(25);
    expect(stale.label).toBe('poor');
    expect(stale.supplyMultiplier).toBe(0.75);
    expect(stale.rating).toBeLessThan(rating.rating);

    // Bad hub data fails clearly.
    expectThrows(() => hubRating({ stopIds: [11], storeLots: [] }, states, at), /at least two/);
    expectThrows(() => hubRating({ stopIds: [11, 11], storeLots: [] }, states, at), /unique/);
    expectThrows(() => hubRating({ stopIds: [11, 0], storeLots: [] }, states, at), /Stop id/);
    expectThrows(
      () => hubRating(null as unknown as Pick<StopHub, 'stopIds' | 'storeLots'>, states, at),
      /Hub is missing/,
    );
    expectThrows(
      () => hubRating({ stopIds: [11, 12] } as unknown as Pick<StopHub, 'stopIds' | 'storeLots'>, states, at),
      /store lots/,
    );
    expectThrows(
      () => hubRating(hub, null as unknown as StationRatingState[], at),
      /must be a list/,
    );
    expectThrows(() => hubRating(hub, states, -1), /Tick/);
    expectThrows(
      () => hubRating(hub, [{ stopId: 11, visits: [{ tick: 10, reliability: 2 }] }], at),
      /reliability/,
    );
  });

  test('waiting cargo age and bad input fail clearly', () => {
    expect(waitingCargoAgeScore([])).toBe(1);
    const grain = makeLot({ id: 1, cargoId: 'grain', amount: 4, ageTicks: 1600 });
    const milk = makeLot({ id: 2, cargoId: 'milk', amount: 2, ageTicks: 80 });
    const score = waitingCargoAgeScore([grain, milk]);
    expect(score).toBeCloseTo((4 * 0.5 + 2 * 0.9) / 6, 10);
    // Lot order does not change the score.
    expect(waitingCargoAgeScore([milk, grain])).toBeCloseTo(score, 12);
    // Spoiled cargo scores zero and lowers the mean.
    const spoiled = makeLot({ id: 3, cargoId: 'bread', amount: 1, ageTicks: 280 });
    expect(waitingCargoAgeScore([grain, spoiled])).toBeCloseTo((4 * 0.5 + 1 * 0) / 5, 10);

    expectThrows(() => createStationRatingState(0), /Stop id/);
    expectThrows(() => createStationRatingState(1.5), /Stop id/);
    expectThrows(() => createStationRatingState(Number.NaN), /Stop id/);

    const state = createStationRatingState(1);
    expectThrows(() => recordStationVisit(state, -1, 0.5), /Tick/);
    expectThrows(() => recordStationVisit(state, 1.5, 0.5), /Tick/);
    expectThrows(() => recordStationVisit(state, 10, -0.1), /reliability/);
    expectThrows(() => recordStationVisit(state, 10, 1.1), /reliability/);
    expectThrows(() => recordStationVisit(state, 10, Number.NaN), /reliability/);
    recordStationVisit(state, 10, 0.8);
    expectThrows(() => recordStationVisit(state, 9, 0.8), /before/);

    expectThrows(() => stationRating(null as unknown as StationRatingState, 10, []), /missing/);
    expectThrows(() => stationRating({ stopId: 0, visits: [] }, 10, []), /Stop id/);
    expectThrows(
      () => stationRating({ stopId: 2, visits: 'x' } as unknown as StationRatingState, 20, []),
      /visits must be a list/,
    );
    expectThrows(
      () => stationRating({ stopId: 2, visits: [{ tick: 10, reliability: 1.2 }] }, 20, []),
      /reliability/,
    );
    expectThrows(
      () => stationRating({ stopId: 2, visits: [{ tick: 30, reliability: 1 }] }, 20, []),
      /after the rating tick/,
    );
    expectThrows(() => stationRating(state, -1, []), /Tick/);
    expectThrows(() => stationRating(state, 10, null as unknown as CargoLot[]), /must be a list/);
    expectThrows(
      () => stationRating(state, 10, [makeLot({ id: 1, cargoId: 'not_a_cargo' })]),
      /Unknown Stage 1 cargo/,
    );
    expectThrows(
      () => stationRating(state, 10, [makeLot({ id: 1, amount: 0 })]),
      /amount/,
    );
    expectThrows(
      () => stationRating(state, 10, [makeLot({ id: 1, ageTicks: 1.5 })]),
      /Cargo ticks/,
    );

    expectThrows(() => waitingCargoAgeScore(null as unknown as CargoLot[]), /must be a list/);
    expectThrows(() => waitingCargoAgeScore([null as unknown as CargoLot]), /must be an object/);
    expectThrows(() => waitingCargoAgeScore([makeLot({ id: 0 })]), /id/);
    expectThrows(() => waitingCargoAgeScore([makeLot({ id: 1, amount: 0 })]), /amount/);
    expectThrows(() => waitingCargoAgeScore([makeLot({ id: 1, amount: 2.5 })]), /amount/);
    expectThrows(
      () => waitingCargoAgeScore([makeLot({ id: 1, ageTicks: -1 })]),
      /Cargo ticks/,
    );
    expectThrows(
      () => waitingCargoAgeScore([makeLot({ id: 1 }), makeLot({ id: 1 })]),
      /repeated/,
    );

    // The module stays plain TypeScript with no Three.js import.
    const source = readFileSync(
      path.join(import.meta.dir, '..', '..', 'src', 'sim', 'cargo', 'rating.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/from\s+['"]three['"]/);
    expect(source).not.toMatch(/from\s+['"].*three/i);
  });
});
