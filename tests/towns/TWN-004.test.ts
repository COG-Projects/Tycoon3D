import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  MAIL_CARGO_DATA,
  MAIL_CARGO_IDS,
  MAIL_CONSUMERS,
  MAIL_PRODUCERS,
  MAIL_STOPS,
  MAIL_TOWN_DEMAND,
  getMailCargoData,
  isMailCargoId,
  validateMailData,
} from '../../src/data/cargo/mail';
import { getCargo } from '../../src/data/cargo/catalog';
import { STAGE1_VEHICLE_TYPES } from '../../src/data/vehicles/stage1';
import { calculatePayment, type PaymentVehicle } from '../../src/sim/cargo/payments';
import { TICKS_PER_DAY } from '../../src/sim/cargo/recipes';
import { productionStock } from '../../src/sim/cargo/production';
import {
  TOWN_DEMAND_RATES,
  advanceTownDemandDays,
  deliverToTownDemand,
  getTownDemandProgress,
} from '../../src/sim/towns/demand';
import {
  advanceMailProduction,
  advanceMailProductionDays,
  calculateMailTownPayment,
  collectMailFromPostOffice,
  createMailProductionWorld,
  deliverMailToSortingHub,
  deliverMailToTown,
  getMailStop,
  mailStockAtPostOffice,
  mailStopAccepts,
  mailStopsForIndustry,
  mailStopsForRole,
  mailTownDailyDemand,
} from '../../src/sim/towns/mail';
import type { GameState, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const CENTER = { x: 7, y: 7 };

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(kind: TownKind = 'village'): GameState {
  const size = 15;
  const town: TownState = {
    id: 1,
    name: 'Testville',
    kind,
    tile: { ...CENTER },
    buildings: [makeBuilding(CENTER)],
  };
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [town],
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

function truckVehicleFor(cargoId: string): PaymentVehicle {
  const truck =
    STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck') ?? STAGE1_VEHICLE_TYPES[0];
  if (!truck) throw new Error('No truck type found.');
  return { transport: 'truck', unitTypes: [truck] };
}

function mailPaymentOptions(cargoId: string, amount: number) {
  const vehicle = truckVehicleFor(cargoId);
  return {
    vehicle,
    options: { distanceTiles: 10, tripTicks: 10, vehicle },
    base: calculatePayment({
      cargoId,
      amount,
      distanceTiles: 10,
      tripTicks: 10,
      vehicle,
    }),
  };
}

describe('TWN-004 mail cargo and town mail demand', () => {
  test('mail is a cargo type with producers, stops and town demand', () => {
    expect(validateMailData()).toEqual([]);
    expect([...MAIL_CARGO_IDS]).toEqual(['mail', 'parcels']);
    expect(isMailCargoId('mail')).toBe(true);
    expect(isMailCargoId('parcels')).toBe(true);
    expect(isMailCargoId('bread')).toBe(false);
    expect(isMailCargoId('grain')).toBe(false);

    for (const cargoId of MAIL_CARGO_IDS) {
      const cargo = getCargo(cargoId);
      const data = getMailCargoData(cargoId);
      expect(cargo.townDemand).toBe('mail');
      expect(data.cargoId).toBe(cargoId);
      expect(data.townDemand).toBe('mail');
      expect(data.name).toBe(cargo.name);
      expect(data.cargoClass).toBe(cargo.cargoClass);
      expect(data.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      expect(data.payRatePerUnitPerTile).toBeGreaterThan(0);
      expect(data.growthPerUnit).toBe(1);
      expect(data.age).toEqual(cargo.age);
      expect(data.producerIndustryIds).toEqual(['post_office']);
      expect(data.consumerIndustryIds).toEqual(['sorting_hub']);
      expect(MAIL_CARGO_DATA.find((entry) => entry.cargoId === cargoId)).toEqual(data);
    }
    expect(getCargo('mail').cargoClass).toBe('mail');
    expect(getCargo('parcels').cargoClass).toBe('general');
    expect(getCargo('mail').payRatePerUnitPerTile).toBe(2.3);
    expect(getCargo('parcels').payRatePerUnitPerTile).toBe(2.5);
    expect(() => getMailCargoData('grain')).toThrow('Unknown mail cargo');

    // Producers: the post office makes both mail and parcels at its catalog rate.
    expect(MAIL_PRODUCERS).toHaveLength(1);
    const postOffice = MAIL_PRODUCERS[0];
    expect(postOffice.industryId).toBe('post_office');
    expect(postOffice.name).toBe('Post Office');
    expect(postOffice.recipeIds).toEqual(['collect_post']);
    expect(postOffice.outputs).toHaveLength(2);
    expect(postOffice.outputs.map((output) => output.cargoId).sort()).toEqual([
      'mail',
      'parcels',
    ]);
    for (const output of postOffice.outputs) {
      expect(output.amountPerBatch).toBe(1);
      expect(output.batchesPerDay).toBe(1.5);
      expect(output.unitsPerDay).toBe(1.5);
    }

    // Consumers: the sorting hub takes both mail and parcels.
    expect(MAIL_CONSUMERS).toHaveLength(1);
    const sortingHub = MAIL_CONSUMERS[0];
    expect(sortingHub.industryId).toBe('sorting_hub');
    expect(sortingHub.name).toBe('Sorting Hub');
    expect(sortingHub.recipeIds).toEqual(['sort_mail', 'sort_parcels']);
    expect(sortingHub.inputs.map((input) => input.cargoId).sort()).toEqual(['mail', 'parcels']);
    for (const input of sortingHub.inputs) {
      expect(input.amountPerBatch).toBe(1);
      expect(input.batchesPerDay).toBe(1.5);
      expect(input.unitsPerDay).toBe(1.5);
    }

    // Town demand: mail category matches the town demand catalog and TWN-003 daily rates.
    expect(MAIL_TOWN_DEMAND.category).toBe('mail');
    expect(MAIL_TOWN_DEMAND.growthPerUnit).toBe(1);
    for (const kind of ['village', 'town', 'city'] as const) {
      expect(MAIL_TOWN_DEMAND.dailyRates[kind]).toBe(TOWN_DEMAND_RATES[kind].mail);
      expect(MAIL_TOWN_DEMAND.dailyRates[kind]).toBeGreaterThan(0);
      expect(mailTownDailyDemand(kind)).toBe(TOWN_DEMAND_RATES[kind].mail);
    }
    expect(MAIL_TOWN_DEMAND.dailyRates).toEqual({ village: 1, town: 2, city: 3 });

    // Stops: post office pickup, town mail stop and sorting hub dropoff.
    expect(MAIL_STOPS).toHaveLength(3);
    expect(MAIL_STOPS.map((stop) => stop.id)).toEqual([
      'post_office_pickup',
      'town_mail_stop',
      'sorting_hub_dropoff',
    ]);
    expect(getMailStop('post_office_pickup').role).toBe('producer_pickup');
    expect(getMailStop('post_office_pickup').accepts).toBe('load');
    expect(getMailStop('town_mail_stop').role).toBe('town_delivery');
    expect(getMailStop('town_mail_stop').accepts).toBe('unload');
    expect(getMailStop('sorting_hub_dropoff').role).toBe('consumer_delivery');
    expect(getMailStop('sorting_hub_dropoff').ownerIndustryIds).toEqual(['sorting_hub']);
    expect(() => getMailStop('unknown_stop')).toThrow('Unknown mail stop');
    expect(mailStopsForIndustry('post_office').map((stop) => stop.id)).toEqual([
      'post_office_pickup',
    ]);
    expect(mailStopsForIndustry('sorting_hub').map((stop) => stop.id)).toEqual([
      'sorting_hub_dropoff',
    ]);
    expect(mailStopsForIndustry('farm')).toEqual([]);
    expect(mailStopsForRole('town_delivery').map((stop) => stop.id)).toEqual(['town_mail_stop']);
    for (const stop of MAIL_STOPS) {
      expect(stop.cargoIds.sort()).toEqual(['mail', 'parcels']);
      expect(mailStopAccepts(stop.id, 'mail')).toBe(true);
      expect(mailStopAccepts(stop.id, 'parcels')).toBe(true);
      expect(mailStopAccepts(stop.id, 'bread')).toBe(false);
      expect(mailStopAccepts(stop.id, 'grain')).toBe(false);
      expect(mailStopAccepts(stop.id, 'not_a_cargo')).toBe(false);
    }
    expect(() => mailStopAccepts('nope', 'mail')).toThrow('Unknown mail stop');
  });

  test('mail production, pickup and sorting hub delivery follow recipes', () => {
    // Seeded mail worlds are deterministic: 2 days make 3 mail and 3 parcels.
    const world = createMailProductionWorld(7);
    const twin = createMailProductionWorld(7);
    const twoDays = advanceMailProductionDays(world, 2);
    const twinDays = advanceMailProductionDays(twin, 2);
    expect(twoDays).toEqual(twinDays);
    expect(world).toEqual(twin);
    expect(twoDays.produced.post_office).toEqual({ mail: 3, parcels: 3 });
    expect(twoDays.producedUnits).toBe(6);
    expect(mailStockAtPostOffice(world, 'mail')).toBe(3);
    expect(mailStockAtPostOffice(world, 'parcels')).toBe(3);

    // One more day makes one more batch of each (1.5 batches per day average).
    const oneDay = advanceMailProduction(world, TICKS_PER_DAY);
    expect(oneDay.produced.post_office).toEqual({ mail: 1, parcels: 1 });
    expect(mailStockAtPostOffice(world, 'mail')).toBe(4);
    expect(mailStockAtPostOffice(world, 'parcels')).toBe(4);

    // Pickup from the post office is limited by stock on hand.
    expect(collectMailFromPostOffice(world, 'mail', 2)).toEqual({ taken: 2, remaining: 2 });
    expect(mailStockAtPostOffice(world, 'mail')).toBe(2);
    expect(collectMailFromPostOffice(world, 'mail', 10)).toEqual({ taken: 2, remaining: 0 });
    expect(mailStockAtPostOffice(world, 'mail')).toBe(0);
    expect(collectMailFromPostOffice(world, 'mail', 1)).toEqual({ taken: 0, remaining: 0 });
    expect(mailStockAtPostOffice(world, 'parcels')).toBe(4);

    // Sorting hub accepts mail and parcels up to the consumer stock cap, then consumes.
    const hubWorld = createMailProductionWorld(1);
    advanceMailProductionDays(hubWorld, 2);
    expect(collectMailFromPostOffice(hubWorld, 'mail', 3)).toEqual({ taken: 3, remaining: 0 });
    expect(collectMailFromPostOffice(hubWorld, 'parcels', 3)).toEqual({ taken: 3, remaining: 0 });
    expect(deliverMailToSortingHub(hubWorld, 'mail', 2)).toEqual({ accepted: 2, rejected: 0 });
    expect(productionStock(hubWorld, 'sorting_hub', 'mail')).toBe(2);
    expect(deliverMailToSortingHub(hubWorld, 'mail', 10)).toEqual({ accepted: 8, rejected: 2 });
    expect(productionStock(hubWorld, 'sorting_hub', 'mail')).toBe(10);
    expect(deliverMailToSortingHub(hubWorld, 'parcels', 3)).toEqual({ accepted: 3, rejected: 0 });
    expect(productionStock(hubWorld, 'sorting_hub', 'parcels')).toBe(3);
    expect(() => deliverMailToSortingHub(hubWorld, 'grain', 1)).toThrow('not a mail cargo');
    const consumedDay = advanceMailProductionDays(hubWorld, 1);
    expect(consumedDay.consumed.sorting_hub?.mail ?? 0).toBeGreaterThan(0);
    expect(consumedDay.consumed.sorting_hub?.parcels ?? 0).toBeGreaterThan(0);
    expect(productionStock(hubWorld, 'sorting_hub', 'mail')).toBeLessThan(10);
    expect(productionStock(hubWorld, 'sorting_hub', 'parcels')).toBeLessThan(3);

    // Bad cargo and amounts are refused.
    expect(() => mailStockAtPostOffice(world, 'grain')).toThrow('not a mail cargo');
    expect(() => mailStockAtPostOffice(world, 'nope')).toThrow('Unknown cargo');
    expect(() => collectMailFromPostOffice(world, 'grain', 1)).toThrow('not a mail cargo');
    expect(() => collectMailFromPostOffice(world, 'mail', -1)).toThrow('whole number');
    expect(() => collectMailFromPostOffice(world, 'mail', 1.5)).toThrow('whole number');
    expect(() => deliverMailToSortingHub(world, 'bread', 1)).toThrow('not a mail cargo');
    expect(() => deliverMailToSortingHub(world, 'mail', -1)).toThrow('whole number');
    expect(() => advanceMailProduction(world, -1)).toThrow('whole number');
    expect(() => createMailProductionWorld(Number.NaN)).toThrow('finite number');
    expect(() => mailTownDailyDemand('metropolis' as never)).toThrow('Unknown town kind');
  });

  test('mail delivery grows towns and feeds town mail demand', () => {
    // 8 mail in a fresh village: mail gives 1 growth point per unit, so 8 points add a building.
    const mailState = makeTownWorld();
    const mailDelivery = deliverMailToTown(mailState, 1, 'mail', 8);
    expect(mailDelivery.townId).toBe(1);
    expect(mailDelivery.cargoId).toBe('mail');
    expect(mailDelivery.category).toBe('mail');
    expect(mailDelivery.stock).toBe(8);
    expect(mailDelivery.delivered).toBe(8);
    expect(mailDelivery.growthThreshold).toBe(8);
    expect(mailDelivery.payment).toBeNull();
    expect(mailDelivery.growth.growthPointsEarned).toBe(8);
    expect(mailDelivery.growth.buildingsAdded).toHaveLength(1);
    expect(mailDelivery.growth.totalGrowthPoints).toBe(8);
    expect(mailDelivery.growth.unspentGrowthPoints).toBe(0);
    expect(mailState.towns[0].buildings).toHaveLength(2);
    const mailProgress = getTownDemandProgress(mailState, 1);
    expect(mailProgress.stock.mail).toBe(8);
    expect(mailProgress.delivered.mail).toBe(8);
    expect(mailProgress.deliveredByCargo).toEqual({ mail: 8 });
    expect(mailProgress.consumed).toEqual({ food: 0, goods: 0, fuel: 0, mail: 0 });

    // Parcels also count as mail demand and grow towns.
    const parcelState = makeTownWorld();
    const parcelDelivery = deliverMailToTown(parcelState, 1, 'parcels', 8);
    expect(parcelDelivery.cargoId).toBe('parcels');
    expect(parcelDelivery.category).toBe('mail');
    expect(parcelDelivery.stock).toBe(8);
    expect(parcelDelivery.growth.buildingsAdded).toHaveLength(1);
    expect(parcelState.towns[0].buildings).toHaveLength(2);
    expect(getTownDemandProgress(parcelState, 1).deliveredByCargo).toEqual({ parcels: 8 });
    expect(getTownDemandProgress(parcelState, 1).delivered.mail).toBe(8);

    // Mail types share one category stock: 3 mail + 3 parcels = 6 points, then 2 more mail
    // reach 8 points and add a building.
    const mixed = makeTownWorld();
    expect(deliverMailToTown(mixed, 1, 'mail', 3).growth.buildingsAdded).toEqual([]);
    expect(deliverMailToTown(mixed, 1, 'parcels', 3).growth.totalGrowthPoints).toBe(6);
    expect(mixed.towns[0].buildings).toHaveLength(1);
    const fifth = deliverMailToTown(mixed, 1, 'mail', 2);
    expect(fifth.stock).toBe(8);
    expect(fifth.delivered).toBe(8);
    expect(fifth.growth.buildingsAdded).toHaveLength(1);
    expect(fifth.growth.totalGrowthPoints).toBe(8);
    expect(mixed.towns[0].buildings).toHaveLength(2);
    expect(getTownDemandProgress(mixed, 1).stock.mail).toBe(8);
    expect(getTownDemandProgress(mixed, 1).deliveredByCargo).toEqual({ mail: 5, parcels: 3 });

    // Village daily mail demand is 1. Four units cover four days, then day 5 is short.
    const demand = makeTownWorld('village');
    deliverMailToTown(demand, 1, 'mail', 2);
    deliverMailToTown(demand, 1, 'parcels', 2);
    const firstDay = advanceTownDemandDays(demand, 1, 1);
    expect(firstDay.days[0].consumed.mail).toBe(1);
    expect(firstDay.days[0].shortage.mail).toBe(0);
    expect(getTownDemandProgress(demand, 1).stock.mail).toBe(3);
    advanceTownDemandDays(demand, 1, 3);
    expect(getTownDemandProgress(demand, 1).stock.mail).toBe(0);
    expect(getTownDemandProgress(demand, 1).consumed.mail).toBe(4);
    expect(getTownDemandProgress(demand, 1).shortage.mail).toBe(0);
    const shortDay = advanceTownDemandDays(demand, 1, 1);
    expect(shortDay.days[0].consumed.mail).toBe(0);
    expect(shortDay.days[0].shortage.mail).toBe(1);
    expect(getTownDemandProgress(demand, 1).shortage.mail).toBe(1);

    // City daily mail demand is 3: 5 mail covers one full day and leaves 2 for day 2.
    const city = makeTownWorld('city');
    deliverMailToTown(city, 1, 'mail', 5);
    const cityDay1 = advanceTownDemandDays(city, 1, 1);
    expect(cityDay1.days[0].consumed.mail).toBe(3);
    expect(cityDay1.days[0].shortage.mail).toBe(0);
    expect(getTownDemandProgress(city, 1).stock.mail).toBe(2);
    const cityDay2 = advanceTownDemandDays(city, 1, 1);
    expect(cityDay2.days[0].consumed.mail).toBe(2);
    expect(cityDay2.days[0].shortage.mail).toBe(1);
    expect(getTownDemandProgress(city, 1).shortage.mail).toBe(1);

    // Zero is accepted without changes; non-mail cargo and bad input are refused.
    const before = JSON.stringify(getTownDemandProgress(demand, 1));
    const zero = deliverMailToTown(demand, 1, 'mail', 0);
    expect(zero.amount).toBe(0);
    expect(zero.stock).toBe(0);
    expect(zero.growth.buildingsAdded).toEqual([]);
    expect(zero.payment).toBeNull();
    expect(JSON.stringify(getTownDemandProgress(demand, 1))).toBe(before);
    expect(() => deliverMailToTown(demand, 1, 'bread', 1)).toThrow('not a mail cargo');
    expect(() => deliverMailToTown(demand, 1, 'grain', 1)).toThrow('not a mail cargo');
    expect(() => deliverMailToTown(demand, 1, 'not_a_cargo', 1)).toThrow('Unknown cargo');
    expect(() => deliverMailToTown(demand, 1, 'mail', -1)).toThrow('whole number');
    expect(() => deliverMailToTown(demand, 1, 'mail', 1.5)).toThrow('whole number');
    expect(() => deliverMailToTown(demand, 999, 'mail', 1)).toThrow('Unknown town');
    expect(JSON.stringify(getTownDemandProgress(demand, 1))).toBe(before);
  });

  test('mail town payments use the CRG-010 payment engine and demand factor', () => {
    const mail = mailPaymentOptions('mail', 4);
    const parcels = mailPaymentOptions('parcels', 4);
    expect(mail.base.payment).toBeGreaterThan(0);
    expect(parcels.base.payment).toBeGreaterThan(0);
    expect(mail.base.cargoClass).toBe('mail');
    expect(parcels.base.cargoClass).toBe('general');
    expect(mail.base.classMultiplier).toBe(1.15);

    // Fresh town: demand factor 1, so mail and parcels pay the exact CRG-010 amount.
    const fresh = makeTownWorld();
    const freshMail = calculateMailTownPayment(fresh, 1, 'mail', 4, mail.options);
    expect(freshMail.payment).toBe(mail.base.payment);
    expect(freshMail.basePayment).toBe(mail.base.payment);
    expect(freshMail.demandFactor).toBe(1);
    expect(freshMail.townId).toBe(1);
    expect(freshMail.cargoId).toBe('mail');
    expect(freshMail.payment).toBeGreaterThan(0);
    const freshParcels = calculateMailTownPayment(fresh, 1, 'parcels', 4, parcels.options);
    expect(freshParcels.payment).toBe(parcels.base.payment);
    expect(freshParcels.basePayment).toBe(parcels.base.payment);
    expect(freshParcels.demandFactor).toBe(1);
    expect(freshParcels.cargoId).toBe('parcels');

    // Starved town: demand factor 0.8 lowers the payment.
    const starved = makeTownWorld();
    advanceTownDemandDays(starved, 1, 1);
    const starvedMail = calculateMailTownPayment(starved, 1, 'mail', 4, mail.options);
    expect(starvedMail.demandFactor).toBe(0.8);
    expect(starvedMail.basePayment).toBe(mail.base.payment);
    expect(starvedMail.payment).toBe(Math.round(mail.base.payment * 0.8));
    expect(starvedMail.payment).toBeLessThan(mail.base.payment);

    // Fully supplied town: demand factor 1.2 raises the payment.
    const supplied = makeTownWorld();
    deliverToTownDemand(supplied, 1, 'bread', 2);
    deliverToTownDemand(supplied, 1, 'goods', 1);
    deliverToTownDemand(supplied, 1, 'fuel', 1);
    deliverToTownDemand(supplied, 1, 'mail', 1);
    advanceTownDemandDays(supplied, 1, 1);
    const suppliedMail = calculateMailTownPayment(supplied, 1, 'mail', 4, mail.options);
    expect(suppliedMail.demandFactor).toBe(1.2);
    expect(suppliedMail.basePayment).toBe(mail.base.payment);
    expect(suppliedMail.payment).toBe(Math.round(mail.base.payment * 1.2));
    expect(suppliedMail.payment).toBeGreaterThan(mail.base.payment);

    // Delivery with payment options returns both growth and the adjusted payment.
    const paid = makeTownWorld();
    const paidDelivery = deliverMailToTown(paid, 1, 'mail', 4, mail.options);
    expect(paidDelivery.payment).not.toBeNull();
    expect(paidDelivery.payment?.payment).toBe(mail.base.payment);
    expect(paidDelivery.payment?.demandFactor).toBe(1);
    expect(paidDelivery.growth.growthPointsEarned).toBe(4);
    expect(paidDelivery.growth.buildingsAdded).toEqual([]);
    expect(paidDelivery.growthThreshold).toBe(8);
    expect(paidDelivery.stock).toBe(4);

    // A starved town pays less and needs more growth points per building (16).
    const starvedDelivery = deliverMailToTown(starved, 1, 'mail', 4, mail.options);
    expect(starvedDelivery.payment?.demandFactor).toBe(0.8);
    expect(starvedDelivery.payment?.payment).toBe(Math.round(mail.base.payment * 0.8));
    expect(starvedDelivery.growthThreshold).toBe(16);
    expect(starvedDelivery.growth.growthPointsEarned).toBe(4);
    expect(starvedDelivery.growth.buildingsAdded).toEqual([]);

    // Zero amount has no payment; bad cargo and input are refused.
    expect(deliverMailToTown(fresh, 1, 'mail', 0, mail.options).payment).toBeNull();
    expect(() => calculateMailTownPayment(fresh, 1, 'bread', 4, mail.options)).toThrow(
      'not a mail cargo',
    );
    expect(() => calculateMailTownPayment(fresh, 1, 'grain', 4, mail.options)).toThrow(
      'not a mail cargo',
    );
    expect(() => calculateMailTownPayment(fresh, 1, 'not_a_cargo', 4, mail.options)).toThrow(
      'Unknown cargo',
    );
    expect(() => calculateMailTownPayment(fresh, 1, 'mail', 4, null as never)).toThrow(
      'Mail payment options are missing',
    );
    expect(() => calculateMailTownPayment(fresh, 999, 'mail', 4, mail.options)).toThrow(
      'Unknown town',
    );
  });

  test('mail modules are plain TypeScript and data-driven', () => {
    const dataSource = readFileSync(
      new URL('../../src/data/cargo/mail.ts', import.meta.url),
      'utf8',
    );
    const simSource = readFileSync(new URL('../../src/sim/towns/mail.ts', import.meta.url), 'utf8');
    for (const source of [dataSource, simSource]) {
      expect(source).not.toMatch(/from\s+['"]three['"]/);
      expect(source).not.toMatch(/from\s+['"][^'"]*(?:render\/|ui\/|audio\/)/);
      expect(source).not.toContain('Math.random');
      expect(source).not.toContain('Date.now');
      expect(source).not.toContain('new Date');
    }
    expect(simSource).toContain('MAIL_TOWN_DEMAND');
    expect(simSource).toContain('deliverToTownDemand');
    expect(simSource).toContain('calculateTownDeliveryPayment');
  });
});
