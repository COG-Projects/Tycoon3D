import { describe, expect, test } from 'bun:test';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { calculatePayment, type PaymentInput, type PaymentVehicle } from '../../src/sim/cargo/payments';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { createSimContext } from '../../src/sim/core/state';
import { tick } from '../../src/sim/core/tick';
import { placeStop } from '../../src/sim/roads/stops';
import { placeTownStop } from '../../src/sim/roads/townStops';
import {
  TOWN_DEMAND_RATES,
  TOWN_DEMAND_RULES,
  advanceTownDemand,
  calculateLiveTownStopPayment,
  calculateTownDeliveryPayment,
  getTownDemandProgress,
  recordLiveTownDelivery,
  recordLiveTownStopDelivery,
  townDemandPayment,
  townDemandRating,
  townPaymentFactor,
  validateTownDemandState,
} from '../../src/sim/towns/demand';
import { TOWN_GROWTH_RULES } from '../../src/sim/towns/growth';
import { townRatingGrowthPointsPerBuilding } from '../../src/sim/towns/rating';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 15;
const CENTER: TileCoord = { x: 7, y: 7 };
const ANCHOR: TileCoord = { x: 7, y: 6 };
const ROAD_ENTRY: TileCoord = { x: 8, y: 6 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id: number, kind: TownKind, tile = CENTER): TownState {
  return {
    id,
    name: `Test ${kind} ${id}`,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeWorld(towns: TownState[]): GameState {
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  // Road line east from the town stop entry, then south along the map edge.
  for (let x = 8; x <= 14; x++) roads[6 * SIZE + x] = true;
  for (let y = 1; y <= 5; y++) roads[y * SIZE + 14] = true;
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads,
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: 50_000, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function setRoad(state: GameState, tile: TileCoord, value: boolean): void {
  state.roads![tile.y * state.mapSize + tile.x] = value;
}

function truckVehicleFor(): PaymentVehicle {
  const truck =
    STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck') ?? STAGE1_VEHICLE_TYPES[0];
  if (!truck) throw new Error('No truck type found.');
  return { transport: 'truck', unitTypes: [truck] };
}

function paymentInput(): PaymentInput {
  return {
    cargoId: 'bread',
    amount: 4,
    distanceTiles: 10,
    tripTicks: 10,
    vehicle: truckVehicleFor(),
  };
}

describe('TWN-009 live town demand', () => {
  test('live ticks advance every town and each day rollover settles it once', () => {
    const village = makeTown(1, 'village', CENTER);
    const town = makeTown(2, 'town', { x: 2, y: 2 });
    const state = makeWorld([village, town]);
    const ctx = createSimContext(state);

    // One live tick advances every town by exactly one tick, with no day settled yet.
    tick(ctx);
    for (const townState of state.towns) {
      const progress = getTownDemandProgress(state, townState.id);
      expect(progress.ticksIntoDay).toBe(1);
      expect(progress.settledDays).toBe(0);
    }
    expect(state.tickInDay).toBe(1);
    expect(state.day).toBe(0);

    // The rest of the live day: the rollover tick settles each town one time.
    for (let i = 1; i < TICKS_PER_DAY; i++) tick(ctx);
    expect(state.day).toBe(1);
    expect(state.tickInDay).toBe(0);
    for (const townState of state.towns) {
      const rates = TOWN_DEMAND_RATES[townState.kind];
      const progress = getTownDemandProgress(state, townState.id);
      const daily = rates.food + rates.goods + rates.fuel + rates.mail;
      expect(progress.settledDays).toBe(1);
      expect(progress.ticksIntoDay).toBe(0);
      expect(progress.shortage).toEqual(rates);
      expect(progress.consumed).toEqual({ food: 0, goods: 0, fuel: 0, mail: 0 });
      expect(progress.lastDayDemand).toBe(daily);
      expect(progress.lastDayShortage).toBe(daily);
      expect(progress.lastSatisfaction).toBe(0);
      expect(progress.shortageDays).toBe(1);
      expect(progress.fullDays).toBe(0);
      expect(progress.partialDays).toBe(0);
      expect(progress.lastDayDemand).not.toBe(daily * TICKS_PER_DAY);
    }
    expect(validateTownDemandState(state.townDemand, state.towns)).toEqual([]);

    // The next tick only counts one tick: no extra day settles on the rollover tick.
    tick(ctx);
    for (const townState of state.towns) {
      const progress = getTownDemandProgress(state, townState.id);
      expect(progress.settledDays).toBe(1);
      expect(progress.ticksIntoDay).toBe(1);
    }

    // A second full day settles each town once more, never once per tick.
    for (let i = 1; i < TICKS_PER_DAY; i++) tick(ctx);
    expect(state.day).toBe(2);
    for (const townState of state.towns) {
      const progress = getTownDemandProgress(state, townState.id);
      expect(progress.settledDays).toBe(2);
      expect(progress.shortageDays).toBe(2);
      expect(progress.ticksIntoDay).toBe(0);
    }

    // A town with no saved progress starts in step with the live day clock: a state saved at
    // the last tick of a day settles that day on the coming rollover, not later.
    const midDay = makeWorld([makeTown(1, 'village', CENTER)]);
    midDay.tickInDay = TICKS_PER_DAY - 1;
    const midCtx = createSimContext(midDay);
    tick(midCtx);
    expect(midDay.day).toBe(1);
    const midProgress = getTownDemandProgress(midDay, 1);
    expect(midProgress.settledDays).toBe(1);
    expect(midProgress.ticksIntoDay).toBe(0);
    expect(midProgress.lastDayDemand).toBe(5);

    // Saved progress that already advanced stays in sync: no tick is counted twice.
    const saved = makeWorld([makeTown(1, 'village', CENTER)]);
    advanceTownDemand(saved, 1, 7);
    saved.tickInDay = 7;
    const savedCtx = createSimContext(saved);
    for (let i = 0; i < TICKS_PER_DAY; i++) tick(savedCtx);
    expect(saved.day).toBe(1);
    expect(getTownDemandProgress(saved, 1).settledDays).toBe(1);
    // After 20 ticks from tick 7, the rollover tick settled one day and the last 7 ticks
    // started the next day, so the town clock stays in step with the live clock.
    expect(getTownDemandProgress(saved, 1).ticksIntoDay).toBe(7);
    expect(getTownDemandProgress(saved, 1).lastDayDemand).toBe(5);
  });

  test('a live delivery to a town-linked stop records stock and uses the town payment rules', () => {
    const state = makeWorld([makeTown(1, 'village', CENTER), makeTown(2, 'village', { x: 2, y: 2 })]);
    const placed = placeTownStop(state, 1, { tile: ANCHOR, name: 'Central Stop' });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop?.id as number;

    // Before any day settles the town is neutral and the delivery fills food demand stock.
    const bread = recordLiveTownStopDelivery(state, stopId, 'bread', 4);
    expect(bread.stopId).toBe(stopId);
    expect(bread.townId).toBe(1);
    expect(bread.cargoId).toBe('bread');
    expect(bread.category).toBe('food');
    expect(bread.amount).toBe(4);
    expect(bread.demand.stock).toBe(4);
    expect(bread.demand.delivered).toBe(4);
    expect(bread.demand.stockByCategory).toEqual({ food: 4, goods: 0, fuel: 0, mail: 0 });
    expect(bread.demand.growth.growthPointsEarned).toBe(4);
    // TWN-015: the live delivery uses the rated threshold from the fresh rating 30
    // (8 / 0.9 = 8.89 -> 9), not the unrated 8 point threshold.
    expect(bread.demand.growthThreshold).toBe(townRatingGrowthPointsPerBuilding(state, 1));
    expect(bread.demand.growthThreshold).toBeGreaterThan(TOWN_GROWTH_RULES.growthPointsPerBuilding);
    expect(bread.rating).toBe(100);
    expect(bread.paymentFactor).toBe(1);
    expect(bread.demand.rating).toBe(townDemandRating(state, 1));
    expect(bread.paymentFactor).toBe(townPaymentFactor(state, 1));
    const progress = getTownDemandProgress(state, 1);
    expect(progress.stock.food).toBe(4);
    expect(progress.delivered.food).toBe(4);
    expect(progress.deliveredByCargo).toEqual({ bread: 4 });

    // The live tick advances town demand: one short day settles with the delivered bread.
    const ctx = createSimContext(state);
    for (let i = 0; i < TICKS_PER_DAY; i++) tick(ctx);
    expect(state.day).toBe(1);
    expect(progress.settledDays).toBe(1);
    expect(progress.consumed.food).toBe(2);
    expect(progress.shortage.food).toBe(0);
    expect(progress.shortage.goods).toBe(1);
    expect(progress.lastSatisfaction).toBeCloseTo(0.4, 10);
    expect(townDemandRating(state, 1)).toBe(40);
    expect(townPaymentFactor(state, 1)).toBeCloseTo(0.96, 10);

    // The next live delivery reports the demand factor from the existing town rules.
    const fuel = recordLiveTownStopDelivery(state, stopId, 'fuel', 1);
    expect(fuel.category).toBe('fuel');
    expect(fuel.demand.stockByCategory).toEqual({ food: 2, goods: 0, fuel: 1, mail: 0 });
    expect(fuel.rating).toBe(townDemandRating(state, 1));
    expect(fuel.paymentFactor).toBe(townPaymentFactor(state, 1));
    expect(fuel.paymentFactor).toBeCloseTo(TOWN_DEMAND_RULES.paymentFactorMin + 0.4 * 0.4, 10);

    // Payment for the delivery uses the shared CRG-010 engine and the town demand factor.
    const input = paymentInput();
    const base = calculatePayment(input);
    const paid = calculateLiveTownStopPayment(state, stopId, input);
    const expected = calculateTownDeliveryPayment(state, 1, input);
    expect(paid).toEqual({ ...expected, stopId });
    expect(paid.stopId).toBe(stopId);
    expect(paid.townId).toBe(1);
    expect(paid.basePayment).toBe(base.payment);
    expect(paid.demandFactor).toBe(townPaymentFactor(state, 1));
    expect(paid.payment).toBe(Math.round(base.payment * paid.demandFactor));
    expect(paid.payment).toBe(townDemandPayment(state, 1, base.payment).payment);
    expect(paid.demandFactor).toBeLessThan(1);
    expect(paid.payment).toBeLessThan(base.payment);

    // recordLiveTownDelivery is the direct town form used by live unloads.
    const direct = recordLiveTownDelivery(state, 2, 'mail', 2);
    expect(direct.townId).toBe(2);
    expect(direct.category).toBe('mail');
    expect(direct.stock).toBe(2);
    expect(direct.paymentFactor).toBe(townPaymentFactor(state, 2));
    expect(getTownDemandProgress(state, 2).stock.mail).toBe(2);

    // Bad amounts and cargos are refused like the shared town demand rules.
    expect(() => recordLiveTownStopDelivery(state, stopId, 'grain', 1)).toThrow('not accepted by towns');
    expect(() => recordLiveTownStopDelivery(state, stopId, 'bread', -1)).toThrow('whole number');
    expect(() => recordLiveTownStopDelivery(state, stopId, 'bread', 1.5)).toThrow('whole number');
    expect(() => recordLiveTownStopDelivery(state, 0, 'bread', 1)).toThrow('positive integer');
    expect(() => recordLiveTownStopDelivery(state, 9999, 'bread', 1)).toThrow('Unknown town stop: 9999.');
  });

  test('a town stop must be linked, road connected and covering its town', () => {
    const state = makeWorld([makeTown(1, 'village', CENTER), makeTown(2, 'village', { x: 2, y: 2 })]);
    const placed = placeTownStop(state, 1, { tile: ANCHOR });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop?.id as number;

    // A plain stop that is not linked to a town is not a town-linked stop.
    const plain = placeStop(state, { kind: 'truck_stop', tile: { x: 3, y: 3 }, orientation: 1 });
    expect(plain.ok).toBe(true);
    const plainId = plain.stop?.id as number;
    expect(() => recordLiveTownStopDelivery(state, plainId, 'bread', 1)).toThrow('Unknown town stop');
    expect(() => calculateLiveTownStopPayment(state, plainId, paymentInput())).toThrow('Unknown town stop');

    // Without the entry road the stop is not road connected.
    setRoad(state, ROAD_ENTRY, false);
    expect(() => recordLiveTownStopDelivery(state, stopId, 'bread', 1)).toThrow('not connected to a road');
    expect(() => calculateLiveTownStopPayment(state, stopId, paymentInput())).toThrow(
      'not connected to a road',
    );
    setRoad(state, ROAD_ENTRY, true);

    // A stop linked to a town it does not cover accepts no town delivery.
    const links = (state as GameState & { townStops?: { stops: Array<{ stopId: number; townId: number }> } })
      .townStops;
    if (!links) throw new Error('Town stop link is missing.');
    links.stops[0].townId = 2;
    expect(() => recordLiveTownStopDelivery(state, stopId, 'bread', 1)).toThrow(
      'does not cover its town',
    );
    expect(() => calculateLiveTownStopPayment(state, stopId, paymentInput())).toThrow(
      'does not cover its town',
    );
    links.stops[0].townId = 1;

    // With the link and road back, the delivery is recorded normally.
    const ok = recordLiveTownStopDelivery(state, stopId, 'bread', 2);
    expect(ok.demand.stock).toBe(2);
    expect(ok.townId).toBe(1);
  });
});
