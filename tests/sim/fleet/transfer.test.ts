import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../../src/data/settings';
import { RAIL_LOCO_TYPES, RAIL_WAGON_TYPES } from '../../../src/data/vehicles/railRoster';
import { STAGE1_VEHICLE_TYPES } from '../../../src/data/vehicles/stage1';
import { spoilTicksFor } from '../../../src/sim/cargo/lots';
import {
  calculatePayment,
  tripTotals,
  type PaymentVehicle,
  type TripLeg,
} from '../../../src/sim/cargo/payments';
import {
  addTravelLeg,
  ageHubStoreCargo,
  createTransferWorld,
  lotTripTotals,
  serveHubStop,
  type TransferVehicle,
  type TransferWorld,
  type TripState,
} from '../../../src/sim/fleet/transfer';
import type { CargoLot, Stop, StopKind } from '../../../src/sim/fleet/types';
import {
  HUB_LINK_DISTANCE,
  canTakeHubLot,
  deriveHubs,
  deriveHubsFromCatchment,
  hubForStop,
  hubStoreLots,
  hubStoreTotals,
  hubStoreUnits,
} from '../../../src/sim/routes/hubs';

function makeStop(id: number, x: number, y: number, kind: StopKind = 'truck_stop'): Stop {
  const tile = { x, y };
  return {
    id,
    kind,
    name: `Stop ${id}`,
    tile,
    orientation: 0,
    tiles: [tile],
    bays: 1,
    industryId: null,
  };
}

function makeLot(
  id: number,
  cargoId: string,
  amount: number,
  ageTicks: number,
  sourceId: number | null,
  stopId: number | null,
  ownerCompanyId: number | null,
): CargoLot {
  return { id, cargoId, amount, ageTicks, sourceId, stopId, ownerCompanyId };
}

function truckPaymentVehicle(): PaymentVehicle {
  const truck = STAGE1_VEHICLE_TYPES.find((type) => type.id === 'small_truck');
  if (!truck) throw new Error('Small truck is missing.');
  return { transport: 'truck', unitTypes: [truck] };
}

const truck = truckPaymentVehicle();

function trainPaymentVehicle(): PaymentVehicle {
  const loco = RAIL_LOCO_TYPES.find((type) => type.id === 'yard_shunter');
  const wagon = RAIL_WAGON_TYPES.find((type) => type.id === 'van_wagon');
  if (!loco || !wagon) throw new Error('Rail test types are missing.');
  return { transport: 'train', unitTypes: [loco, wagon] };
}

const train = trainPaymentVehicle();

describe('FLT-021 multimodal hubs', () => {
  test('derives hubs from stop positions within 4 tiles and shares one cargo store', () => {
    expect(HUB_LINK_DISTANCE).toBe(4);
    const s1 = makeStop(1, 5, 5);
    const s2 = makeStop(2, 8, 5, 'rail_station');
    const s3 = makeStop(3, 11, 6);
    const lone = makeStop(4, 30, 30, 'dock');
    const pairA = makeStop(5, 40, 40);
    const pairB = makeStop(6, 42, 40);
    const pairRail = makeStop(7, 42, 43, 'rail_station');
    const stops = [s1, s2, s3, lone, pairA, pairB, pairRail];

    const lots: CargoLot[] = [
      makeLot(1, 'grain', 4, 10, 11, 1, 1),
      makeLot(2, 'flour', 3, 20, 12, 2, 1),
      makeLot(3, 'grain', 2, 30, 13, 3, 1),
      makeLot(4, 'grain', 5, 0, 14, 1, null), // public supply is not hub stock
      makeLot(5, 'flour', 1, 5, 15, 2, 2), // rival company stock
      makeLot(6, 'grain', 7, 1, 16, 4, 1), // outside the hub
      makeLot(7, 'planks', 6, 2, 17, 7, 1),
      makeLot(8, 'grain', 9, 3, 18, 6, 2),
      makeLot(9, 'bread', 2, 4, 19, null, 1), // in transit, not at a stop
    ];

    const hubs = deriveHubs(stops, lots);
    expect(hubs.map((hub) => hub.stopIds)).toEqual([
      [1, 2, 3],
      [5, 6, 7],
    ]);
    expect(hubs.map((hub) => hub.kinds)).toEqual([
      ['truck_stop', 'rail_station'],
      ['truck_stop', 'rail_station'],
    ]);
    expect(hubs[0].hubId).toBe('hub:1');
    expect(hubs[0].name).toBe('Stop 1 + Stop 2 + Stop 3');
    expect(hubs[0].stopNames).toEqual(['Stop 1', 'Stop 2', 'Stop 3']);
    expect(hubs[0].tile).toEqual({ x: 5, y: 5 });

    // One shared store for all member stops, including all companies in the hub view.
    expect(hubs[0].storeLots.map((lot) => lot.id)).toEqual([1, 2, 3, 5]);
    expect(hubs[0].store).toEqual({ grain: 6, flour: 4 });
    expect(hubs[1].storeLots.map((lot) => lot.id)).toEqual([7, 8]);
    expect(hubs[1].store).toEqual({ planks: 6, grain: 9 });
    expect(hubForStop(2, hubs)).toBe(hubs[0]);
    expect(hubForStop(3, hubs)).toBe(hubs[0]);
    expect(hubForStop(4, hubs)).toBeNull();
    expect(hubForStop(5, hubs)).toBe(hubs[1]);
    expect(hubForStop(7, hubs)).toBe(hubs[1]);

    // Same-kind pair alone is not a hub; the rail stop makes the group a hub.
    expect(deriveHubs([pairA, pairB], lots)).toEqual([]);
    expect(deriveHubs([pairA, pairB, pairRail], lots).length).toBe(1);

    // Distance 4 joins; distance 5 does not (closest tiles decide).
    const at4 = makeStop(10, 9, 5, 'rail_station');
    expect(deriveHubs([s1, at4])[0].stopIds).toEqual([1, 10]);
    const at5 = makeStop(11, 10, 5, 'rail_station');
    expect(deriveHubs([s1, at5])).toEqual([]);
    const longRail: Stop = {
      ...makeStop(12, 9, 8, 'rail_station'),
      tiles: [
        { x: 9, y: 8 },
        { x: 9, y: 7 },
        { x: 9, y: 6 },
        { x: 9, y: 5 },
      ],
    };
    expect(deriveHubs([s1, longRail])[0].stopIds).toEqual([1, 12]);

    // Company helpers: rival and public lots cannot be taken; store totals filter by company.
    const hub = hubs[0];
    expect(hubStoreLots(lots, hub, 1).map((lot) => lot.id)).toEqual([1, 2, 3]);
    expect(hubStoreLots(lots, hub, 2).map((lot) => lot.id)).toEqual([5]);
    expect(hubStoreTotals(lots, hub.stopIds, 1)).toEqual({ grain: 6, flour: 3 });
    expect(hubStoreTotals(lots, hub.stopIds, 2)).toEqual({ flour: 1 });
    expect(hubStoreUnits(lots, hub.stopIds, 1, 'grain')).toBe(6);
    expect(hubStoreUnits(lots, hub.stopIds, 2, 'grain')).toBe(0);
    expect(canTakeHubLot(lots[0], hub.stopIds, 1)).toBe(true);
    expect(canTakeHubLot(lots[0], hub.stopIds, 2)).toBe(false);
    expect(canTakeHubLot(lots[3], hub.stopIds, 1)).toBe(false); // public
    expect(canTakeHubLot(lots[4], hub.stopIds, 1)).toBe(false); // rival
    expect(canTakeHubLot(lots[8], hub.stopIds, 1)).toBe(false); // in transit

    // Plain data and input purity.
    expect(JSON.parse(JSON.stringify(hub))).toEqual(hub);
    const before = JSON.stringify(lots);
    deriveHubs(stops, lots);
    expect(JSON.stringify(lots)).toBe(before);

    // Catchment bridge agrees on membership.
    const world = { mapSize: 60, roads: new Array<boolean>(60 * 60).fill(false) };
    const bridged = deriveHubsFromCatchment([s1, s2, s3, lone], world, lots);
    expect(bridged.map((entry) => entry.stopIds)).toEqual([[1, 2, 3]]);
    expect(bridged[0].storeLots.map((lot) => lot.id)).toEqual([1, 2, 3, 5]);

    // Bad input fails clearly.
    expect(() => deriveHubs([makeStop(1, 1, 1), makeStop(1, 2, 2)])).toThrow();
    expect(() => deriveHubs([{ ...s1, id: 0 }])).toThrow();
    expect(() => deriveHubs([{ ...s1, tiles: [] }])).toThrow();
    expect(() => deriveHubs(null as unknown as Stop[])).toThrow();
  });
});

describe('FLT-021 transfer orders and shared hub store', () => {
  const stops = [makeStop(1, 5, 5), makeStop(2, 8, 5, 'rail_station'), makeStop(3, 30, 30, 'dock')];
  const hubs = deriveHubs(stops, []);

  function emptyWorld(companyId = 1, lots: CargoLot[] = [], trips: Record<number, TripState> = {}, nextLotId = 100): TransferWorld {
    return createTransferWorld(companyId, lots, trips, nextLotId);
  }

  function vehicle(lots: CargoLot[], capacity: number | null = 10, accepts: readonly string[] | null = null): TransferVehicle {
    return { lots, capacity, accepts };
  }

  function cargoLot(id: number, cargoId: string, amount: number, ageTicks = 0, sourceId = 42): CargoLot {
    return makeLot(id, cargoId, amount, ageTicks, sourceId, null, 1);
  }

  test('transfer order unloads matching cargo into the hub store without payment', () => {
    const world = emptyWorld();
    const truck1 = vehicle([
      cargoLot(50, 'grain', 5, 12, 42),
      cargoLot(51, 'flour', 3, 7, 43),
    ]);
    const worldBefore = JSON.stringify(world);
    const vehicleBefore = JSON.stringify(truck1);
    const leg: TripLeg = { distanceTiles: 10, tripTicks: 40 };

    const result = serveHubStop(world, truck1, {
      order: { load: 'transfer', waitTicks: 0, cargoId: 'grain' },
      stopId: 1,
      hubs,
      leg,
      paymentVehicle: truck,
    });
    expect(result.ok).toBe(true);
    expect(result.transferred).toEqual([{ cargoId: 'grain', amount: 5 }]);
    expect(result.sold).toEqual([]);
    expect(result.payment).toBe(0);
    expect(result.payments).toEqual([]);
    expect(result.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(result.hubStore).toEqual({ grain: 5 });

    // The stored lot keeps its id, amount, age and source; the leg is in its trip history.
    expect(result.world.lots.length).toBe(1);
    const stored = result.world.lots[0];
    expect(stored).toEqual({
      id: 50,
      cargoId: 'grain',
      amount: 5,
      ageTicks: 12,
      sourceId: 42,
      stopId: 1,
      ownerCompanyId: 1,
    });
    expect(result.world.trips[50]).toEqual({ legs: [leg], storageTicks: 0 });
    // Non-matching cargo stays on the vehicle, with its leg recorded.
    expect(result.vehicle.lots.length).toBe(1);
    expect(result.vehicle.lots[0].cargoId).toBe('flour');
    expect(result.vehicle.lots[0].amount).toBe(3);
    expect(result.world.trips[51]).toEqual({ legs: [leg], storageTicks: 0 });

    // Inputs are not changed.
    expect(JSON.stringify(world)).toBe(worldBefore);
    expect(JSON.stringify(truck1)).toBe(vehicleBefore);

    // Without a cargo filter, all cargo transfers into the shared store at the visited stop.
    const empty = vehicle([cargoLot(60, 'flour', 2, 3, 43)]);
    const all = serveHubStop(result.world, empty, {
      order: { load: 'transfer', waitTicks: 0, cargoId: null },
      stopId: 2,
      hubs,
    });
    expect(all.ok).toBe(true);
    expect(all.transferred).toEqual([{ cargoId: 'flour', amount: 2 }]);
    expect(all.hubStore).toEqual({ grain: 5, flour: 2 });
    expect(all.world.lots.find((lot) => lot.id === 60)?.stopId).toBe(2);

    // Transfer needs a hub stop.
    const noHub = serveHubStop(world, truck1, {
      order: { load: 'transfer', waitTicks: 0, cargoId: null },
      stopId: 3,
      hubs,
    });
    expect(noHub.ok).toBe(false);
    if (!noHub.ok) expect(noHub.errors.join(' ')).toContain('hub');
  });

  test('load and full orders take hub cargo first, then local public supply', () => {
    const hubWorld = emptyWorld(1, [
      makeLot(10, 'grain', 5, 2, 42, 1, 1), // company hub stock at stop 1
      makeLot(11, 'grain', 2, 3, 42, 2, 1), // same shared store at stop 2
      makeLot(12, 'flour', 4, 1, 43, 2, 1), // another hub cargo
      makeLot(20, 'grain', 20, 4, 44, 2, null), // local public supply at stop 2
      makeLot(21, 'grain', 99, 0, 45, 2, 2), // rival company lot, never taken
      makeLot(22, 'grain', 50, 0, 46, 1, null), // public supply at a different stop
    ]);
    const visitor = vehicle([], 10, ['grain']);

    const loaded = serveHubStop(hubWorld, visitor, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 2,
      hubs,
      paymentVehicle: truck,
    });
    expect(loaded.ok).toBe(true);
    // Hub grain 7 is taken first, then 3 from local supply at stop 2 to reach capacity 10.
    expect(loaded.loaded).toEqual([{ cargoId: 'grain', amount: 10 }]);
    expect(loaded.payment).toBe(0);
    expect(loaded.vehicle.lots.reduce((sum, lot) => sum + lot.amount, 0)).toBe(10);
    expect(loaded.hubStore).toEqual({ flour: 4 });
    // Company hub grain is gone from both member stops; rival stock and the other stop stay.
    expect(loaded.world.lots.some((lot) => lot.id === 10 || lot.id === 11)).toBe(false);
    expect(loaded.world.lots.find((lot) => lot.id === 20)?.amount).toBe(17);
    expect(loaded.world.lots.find((lot) => lot.id === 21)?.amount).toBe(99);
    expect(loaded.world.lots.find((lot) => lot.id === 22)?.amount).toBe(50);
    // Inputs are not changed.
    expect(hubWorld.lots.find((lot) => lot.id === 10)?.amount).toBe(5);
    expect(visitor.lots).toEqual([]);

    // Hub cargo moved to the vehicle keeps its lot id and trip history.
    const movedHubLot = loaded.vehicle.lots.find((lot) => lot.id === 10);
    expect(movedHubLot).toBeDefined();
    expect(movedHubLot?.stopId).toBeNull();
    expect(movedHubLot?.ownerCompanyId).toBe(1);

    // A full load with only hub cargo leaves room and waits when refill can still arrive.
    const smallHub = emptyWorld(1, [
      makeLot(30, 'grain', 2, 0, 42, 1, 1),
      makeLot(31, 'flour', 8, 0, 43, 2, 1),
      makeLot(32, 'grain', 1, 0, 44, 2, null),
    ]);
    const fullVehicle = vehicle([], 10, ['grain']);
    const full = serveHubStop(smallHub, fullVehicle, {
      order: { load: 'full', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      refill: { grain: 5 },
    });
    expect(full.ok).toBe(true);
    expect(full.loaded).toEqual([{ cargoId: 'grain', amount: 2 }]);
    expect(full.waitingForFullLoad).toBe(true);
    expect(full.dwellTicks).toBe(0);
    // Hub flour is not taken because grain was chosen first and the vehicle accepts grain only.
    expect(full.hubStore).toEqual({ flour: 8 });
    // Without refill and no local grain at stop 1, the full load does not wait.
    const fullNoRefill = serveHubStop(smallHub, fullVehicle, {
      order: { load: 'full', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(fullNoRefill.ok).toBe(true);
    expect(fullNoRefill.waitingForFullLoad).toBe(false);
    expect(fullNoRefill.dwellTicks).toBe(SETTINGS.stationDwellTicks);

    // A cargo filter on a load order only takes that cargo; local supply fills after hub cargo.
    const filterWorld = emptyWorld(1, [
      makeLot(40, 'flour', 4, 0, 42, 1, 1),
      makeLot(41, 'grain', 3, 0, 43, 1, 1),
      makeLot(42, 'grain', 5, 0, 44, 1, null),
    ]);
    const filtered = serveHubStop(filterWorld, vehicle([]), {
      order: { load: 'load', waitTicks: 0, cargoId: 'grain' },
      stopId: 1,
      hubs,
    });
    expect(filtered.ok).toBe(true);
    expect(filtered.loaded).toEqual([{ cargoId: 'grain', amount: 8 }]);
    expect(filtered.hubStore).toEqual({ flour: 4 });
    expect(filtered.vehicle.lots.every((lot) => lot.cargoId === 'grain')).toBe(true);
  });

  test('rival companies cannot take company hub cargo', () => {
    const world = emptyWorld(1, [
      makeLot(70, 'grain', 40, 0, 42, 1, 2), // rival hub lot in the same hub
      makeLot(71, 'grain', 3, 0, 43, 1, null), // public supply at stop 1
    ]);
    const result = serveHubStop(world, vehicle([]), {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(result.ok).toBe(true);
    expect(result.loaded).toEqual([{ cargoId: 'grain', amount: 3 }]);
    expect(result.world.lots.find((lot) => lot.id === 70)?.amount).toBe(40);
    expect(result.vehicle.lots.some((lot) => lot.ownerCompanyId === 2)).toBe(false);

    // A rival lot at another hub member stop is also not offered at the visited stop.
    const awayWorld = emptyWorld(1, [
      makeLot(72, 'grain', 9, 0, 42, 2, 2),
      makeLot(73, 'grain', 4, 0, 43, 2, 1),
    ]);
    const away = serveHubStop(awayWorld, vehicle([]), {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(away.ok).toBe(true);
    expect(away.loaded).toEqual([{ cargoId: 'grain', amount: 4 }]);
    expect(away.world.lots.find((lot) => lot.id === 72)?.amount).toBe(9);

    // Rival company loading from the same shared hub takes its own cargo only.
    const rivalWorld = emptyWorld(2, [
      makeLot(80, 'grain', 6, 0, 42, 1, 2),
      makeLot(81, 'grain', 7, 0, 43, 2, 1),
    ]);
    const rival = serveHubStop(rivalWorld, vehicle([], 10, null), {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(rival.ok).toBe(true);
    expect(rival.loaded).toEqual([{ cargoId: 'grain', amount: 6 }]);
    expect(rival.world.lots.find((lot) => lot.id === 81)?.amount).toBe(7);
  });

  test('final sell pays once using total trip time across legs and hub storage', () => {
    const legIn: TripLeg = { distanceTiles: 10, tripTicks: 40 };
    const legOut: TripLeg = { distanceTiles: 30, tripTicks: 80 };
    const storageTicks = 60;

    // Leg 1: a train brings 10 fresh flour from the source to hub stop 1 and transfers it.
    const startLot = cargoLot(50, 'flour', 10, 0, 42);
    const world0 = emptyWorld(1, [], {}, 100);
    const truckA = vehicle([startLot], 34);
    const transfer = serveHubStop(world0, truckA, {
      order: { load: 'transfer', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      leg: legIn,
      paymentVehicle: train,
    });
    expect(transfer.ok).toBe(true);
    expect(transfer.payment).toBe(0);
    expect(transfer.payments).toEqual([]);
    expect(transfer.world.lots.find((lot) => lot.id === 50)?.amount).toBe(10);
    expect(transfer.vehicle.lots).toEqual([]);

    // Cargo waits in the hub store: age, storage ticks and spoil timer all move.
    const stored = ageHubStoreCargo(transfer.world, storageTicks, hubs[0].stopIds);
    expect(stored.lots[0].ageTicks).toBe(storageTicks);
    expect(stored.trips[50]).toEqual({ legs: [legIn], storageTicks });
    expect(lotTripTotals(stored, 50)).toEqual({
      distanceTiles: legIn.distanceTiles,
      tripTicks: legIn.tripTicks + storageTicks,
    });

    // Leg 2: a second vehicle loads the hub cargo at stop 2 for free, then delivers to stop 3.
    const truckB = vehicle([], 34);
    const load = serveHubStop(stored, truckB, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 2,
      hubs,
    });
    expect(load.ok).toBe(true);
    expect(load.payment).toBe(0);
    expect(load.loaded).toEqual([{ cargoId: 'flour', amount: 10 }]);
    expect(load.hubStore).toEqual({});
    expect(load.vehicle.lots.length).toBe(1);
    expect(load.vehicle.lots[0].id).toBe(50);
    expect(load.vehicle.lots[0].ageTicks).toBe(storageTicks);
    expect(load.world.trips[50]).toEqual({ legs: [legIn], storageTicks });

    const delivered = serveHubStop(load.world, load.vehicle, {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 3,
      hubs,
      leg: legOut,
      acceptFromVehicle: ['flour'],
      paymentVehicle: train,
    });
    expect(delivered.ok).toBe(true);
    expect(delivered.sold).toEqual([{ cargoId: 'flour', amount: 10 }]);
    expect(delivered.vehicle.lots).toEqual([]);
    expect(delivered.payments.length).toBe(1);

    const totals = tripTotals([legIn, legOut], storageTicks);
    expect(totals).toEqual({ distanceTiles: 40, tripTicks: 180 });
    const expected = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 40,
      tripTicks: 180,
      vehicle: train,
      ageTicks: storageTicks,
    });
    expect(delivered.payments[0].distanceTiles).toBe(40);
    expect(delivered.payments[0].tripTicks).toBe(180);
    expect(delivered.payments[0].payment).toBe(expected.payment);
    expect(delivered.payment).toBe(expected.payment);
    // One payment only: transfer and load paid nothing, and the final sale pays once.
    expect(transfer.payment + load.payment).toBe(0);
    expect(delivered.payments.length).toBe(1);
    // Restarting the clock at the hub would pay more, so the storage ticks really count.
    const restarted = calculatePayment({
      cargoId: 'flour',
      amount: 10,
      distanceTiles: 40,
      tripTicks: 80,
      vehicle: train,
      ageTicks: 0,
    });
    expect(expected.payment).toBeLessThan(restarted.payment);

    // Inputs were not changed by the whole flow.
    expect(startLot.ageTicks).toBe(0);
    expect(startLot.amount).toBe(10);
    expect(transfer.world.trips[50]?.storageTicks).toBe(0);
  });

  test('hub cargo decays and spoils while waiting; public and rival lots are left alone', () => {
    const world = emptyWorld(
      1,
      [
        makeLot(1, 'bread', 4, 0, 42, 1, 1), // company hub lot
        makeLot(2, 'bread', 5, 10, 43, 2, 1), // same shared store, older
        makeLot(3, 'flour', 7, 5, 44, 2, 1),
        makeLot(4, 'grain', 8, 3, 45, 1, 2), // rival hub lot
        makeLot(5, 'grain', 9, 2, 46, 1, null), // public supply
        makeLot(6, 'grain', 6, 1, 47, null, 1), // in transit
      ],
      {
        1: { legs: [{ distanceTiles: 10, tripTicks: 20 }], storageTicks: 0 },
        4: { legs: [], storageTicks: 0 },
      },
    );

    // Age 40 ticks: company hub lots age and gain storage ticks; others stay put.
    const aged = ageHubStoreCargo(world, 40, hubs[0].stopIds);
    expect(aged.lots.find((lot) => lot.id === 1)).toEqual({
      id: 1,
      cargoId: 'bread',
      amount: 4,
      ageTicks: 40,
      sourceId: 42,
      stopId: 1,
      ownerCompanyId: 1,
    });
    expect(aged.lots.find((lot) => lot.id === 2)?.ageTicks).toBe(50);
    expect(aged.lots.find((lot) => lot.id === 3)?.ageTicks).toBe(45);
    expect(aged.trips[1]).toEqual({ legs: [{ distanceTiles: 10, tripTicks: 20 }], storageTicks: 40 });
    expect(aged.trips[2]).toEqual({ legs: [], storageTicks: 40 });
    expect(aged.lots.find((lot) => lot.id === 4)?.ageTicks).toBe(3);
    expect(aged.lots.find((lot) => lot.id === 5)?.ageTicks).toBe(2);
    expect(aged.lots.find((lot) => lot.id === 6)?.ageTicks).toBe(1);
    expect(aged.trips[4]).toEqual({ legs: [], storageTicks: 0 });
    expect(world.lots.find((lot) => lot.id === 1)?.ageTicks).toBe(0);

    // Age past the bread spoil age: company bread lots removed, flour survives.
    const spoiled = ageHubStoreCargo(aged, spoilTicksFor('bread'), hubs[0].stopIds);
    expect(spoiled.lots.some((lot) => lot.id === 1 || lot.id === 2)).toBe(false);
    expect(spoiled.trips[1]).toBeUndefined();
    expect(spoiled.trips[2]).toBeUndefined();
    expect(spoiled.lots.find((lot) => lot.id === 3)?.amount).toBe(7);
    expect(spoiled.lots.find((lot) => lot.id === 4)?.amount).toBe(8);
    expect(spoiled.lots.find((lot) => lot.id === 5)?.amount).toBe(9);
    expect(hubStoreTotals(spoiled.lots, hubs[0].stopIds, 1)).toEqual({ flour: 7 });

    // Hub store is empty for bread, and loading finds nothing from the spoiled hub stock.
    const emptyTruck = serveHubStop(spoiled, vehicle([], 10, ['bread']), {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(emptyTruck.ok).toBe(true);
    expect(emptyTruck.loaded).toEqual([]);

    // Without a stop filter all company lots at stops age (still skipping in-transit lots).
    const allStops = ageHubStoreCargo(world, 10);
    expect(allStops.lots.find((lot) => lot.id === 1)?.ageTicks).toBe(10);
    expect(allStops.lots.find((lot) => lot.id === 4)?.ageTicks).toBe(3);
    expect(allStops.lots.find((lot) => lot.id === 6)?.ageTicks).toBe(1);

    // Bad ticks throw and inputs are unchanged.
    expect(() => ageHubStoreCargo(world, -1)).toThrow();
    expect(() => ageHubStoreCargo(world, 1.5)).toThrow();
    expect(world.lots.find((lot) => lot.id === 1)?.ageTicks).toBe(0);
  });

  test('validates inputs and handles wait, skip, noLoad and travel legs safely', () => {
    const world = emptyWorld(1, [
      makeLot(1, 'grain', 4, 0, 42, 1, 1),
      makeLot(2, 'grain', 3, 0, 43, 1, null),
    ]);
    const vehicleWithCargo = vehicle([cargoLot(10, 'flour', 2, 0, 44)], 10);

    // Bad world, vehicle, order, leg and options fail cleanly.
    expect(serveHubStop(null as unknown as TransferWorld, vehicleWithCargo, {
      order: { load: 'load' },
      stopId: 1,
      hubs,
    }).ok).toBe(false);
    expect(serveHubStop(world, { lots: null } as unknown as TransferVehicle, {
      order: { load: 'load' },
      stopId: 1,
      hubs,
    }).ok).toBe(false);
    expect(serveHubStop(world, vehicleWithCargo, {
      order: { load: 'bogus' },
      stopId: 1,
      hubs,
    }).ok).toBe(false);
    expect(serveHubStop(world, vehicleWithCargo, {
      order: { load: 'wait', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    }).ok).toBe(false);
    expect(serveHubStop(world, vehicleWithCargo, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      leg: { distanceTiles: -1, tripTicks: 0 },
    }).ok).toBe(false);
    expect(serveHubStop(world, vehicleWithCargo, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      localSupply: 'nope' as unknown as CargoLot[],
    }).ok).toBe(false);
    expect(serveHubStop(world, vehicleWithCargo, {
      order: { load: 'load', waitTicks: 0, cargoId: null },
      stopId: 0,
      hubs,
    }).ok).toBe(false);

    // Selling needs a payment vehicle; failing sale leaves inputs and outputs clean.
    const noPay = serveHubStop(world, vehicleWithCargo, {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      acceptFromVehicle: ['flour'],
    });
    expect(noPay.ok).toBe(false);
    if (!noPay.ok) expect(noPay.errors.join(' ')).toContain('payment vehicle');

    // noLoad unloads accepted cargo for sale and loads nothing; non-accepted cargo stays.
    const mixed = vehicle([
      cargoLot(20, 'grain', 2, 0, 42),
      cargoLot(21, 'flour', 3, 0, 43),
    ]);
    const noLoad = serveHubStop(world, mixed, {
      order: { load: 'noLoad', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      acceptFromVehicle: ['grain'],
      paymentVehicle: truck,
      leg: { distanceTiles: 5, tripTicks: 10 },
    });
    expect(noLoad.ok).toBe(true);
    expect(noLoad.sold).toEqual([{ cargoId: 'grain', amount: 2 }]);
    expect(noLoad.vehicle.lots.map((lot) => lot.cargoId)).toEqual(['flour']);
    expect(noLoad.loaded).toEqual([]);
    expect(noLoad.payments.length).toBe(1);
    expect(noLoad.payments[0].distanceTiles).toBe(5);
    expect(noLoad.payments[0].tripTicks).toBe(10);

    // noUnload unloads nothing and loads nothing, even when the stop accepts and offers cargo.
    const noUnload = serveHubStop(world, mixed, {
      order: { load: 'noUnload', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      acceptFromVehicle: ['grain'],
      paymentVehicle: truck,
    });
    expect(noUnload.ok).toBe(true);
    expect(noUnload.skipped).toBe(false);
    expect(noUnload.sold).toEqual([]);
    expect(noUnload.loaded).toEqual([]);
    expect(noUnload.transferred).toEqual([]);
    expect(noUnload.payment).toBe(0);
    expect(noUnload.payments).toEqual([]);
    expect(noUnload.vehicle.lots.map((lot) => lot.cargoId)).toEqual(['grain', 'flour']);
    expect(noUnload.dwellTicks).toBe(SETTINGS.stationDwellTicks);
    expect(noUnload.hubStore).toEqual({ grain: 4 });

    // skipAlways passes a stop without service, even a stop that is not in a hub.
    const skipAlways = serveHubStop(world, mixed, {
      order: { load: 'skipAlways', waitTicks: 0, cargoId: null },
      stopId: 3,
      hubs,
      acceptFromVehicle: ['grain'],
      paymentVehicle: truck,
    });
    expect(skipAlways.ok).toBe(true);
    expect(skipAlways.skipped).toBe(true);
    expect(skipAlways.dwellTicks).toBe(0);
    expect(skipAlways.sold).toEqual([]);
    expect(skipAlways.loaded).toEqual([]);
    expect(skipAlways.transferred).toEqual([]);
    expect(skipAlways.payment).toBe(0);
    expect(skipAlways.vehicle.lots.map((lot) => lot.cargoId)).toEqual(['grain', 'flour']);

    // Skip passes an empty vehicle without stopping.
    const skipped = serveHubStop(world, vehicle([], 10), {
      order: { load: 'skip', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(skipped.ok).toBe(true);
    expect(skipped.skipped).toBe(true);
    expect(skipped.dwellTicks).toBe(0);
    expect(skipped.loaded).toEqual([]);

    // Skip passes a full vehicle too, but loads an empty one that is not full.
    const full = serveHubStop(world, vehicle([cargoLot(30, 'flour', 10, 0, 42)], 10), {
      order: { load: 'skip', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(full.skipped).toBe(true);
    const notFull = serveHubStop(world, vehicle([cargoLot(31, 'grain', 2, 0, 42)], 10), {
      order: { load: 'skip', waitTicks: 0, cargoId: null },
      stopId: 1,
      hubs,
      acceptFromVehicle: [],
    });
    expect(notFull.skipped).toBe(false);
    expect(notFull.loaded).toEqual([{ cargoId: 'grain', amount: 7 }]);

    // Wait orders load/unload and report their wait ticks.
    const waited = serveHubStop(world, vehicle([], 10), {
      order: { load: 'wait', waitTicks: 25, cargoId: null },
      stopId: 1,
      hubs,
    });
    expect(waited.ok).toBe(true);
    expect(waited.dwellTicks).toBe(25);
    expect(waited.loaded).toEqual([{ cargoId: 'grain', amount: 7 }]);

    // addTravelLeg adds the leg to every carried lot and validates the leg.
    const before = vehicle([cargoLot(40, 'grain', 1), cargoLot(41, 'flour', 1)]);
    const moved = addTravelLeg(emptyWorld(), before, { distanceTiles: 4, tripTicks: 9 });
    expect(moved.world.trips[40]).toEqual({ legs: [{ distanceTiles: 4, tripTicks: 9 }], storageTicks: 0 });
    expect(moved.world.trips[41]).toEqual({ legs: [{ distanceTiles: 4, tripTicks: 9 }], storageTicks: 0 });
    expect(before.lots[0]).toBeDefined();
    expect(() => addTravelLeg(emptyWorld(), before, { distanceTiles: 1, tripTicks: -1 })).toThrow();

    // createTransferWorld validates and picks the next lot id.
    expect(() => createTransferWorld(0)).toThrow();
    const made = createTransferWorld(1, [makeLot(5, 'grain', 1, 0, null, 1, null)]);
    expect(made.nextLotId).toBe(6);
  });
});
