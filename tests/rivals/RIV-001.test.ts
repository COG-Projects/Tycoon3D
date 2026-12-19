import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { calculatePayment } from '../../src/sim/cargo/payments';
import {
  DEFAULT_LEDGER_NOTES,
  ledgerTotals,
  reconcileCash,
  recordDeliveryIncome,
  recordLedgerEntry,
  recordLoanBorrowed,
  recordLoanInterest,
  recordLoanRepayment,
  recordRunningCost,
  validateLedger,
} from '../../src/sim/economy/ledger';
import { LOAN_RULES } from '../../src/sim/economy/loans';
import { quoteVehicleResale, sellVehicleWithResale } from '../../src/sim/economy/resale';
import { FLEET_VEHICLE_REGISTRY, buyVehicle } from '../../src/sim/fleet/actions';
import { getRunningCostPerDay } from '../../src/sim/fleet/stats';
import {
  RIVAL_COMPANY_SAVE_VERSION,
  addRivalRoute,
  advanceRivalDay,
  borrowRivalLoan,
  buyRivalVehicle,
  createRivalCompany,
  loadRivalCompanies,
  loadRivalCompany,
  recordRivalDelivery,
  repayRivalLoan,
  saveRivalCompanies,
  saveRivalCompany,
  sellRivalVehicle,
  validateRivalCompany,
  type RivalCompanyState,
} from '../../src/sim/rivals/company';
import type { GameState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const ROAD_DEPOT_ID = 9001;
const RAIL_DEPOT_ID = 9002;
const RAIL_DEPOT = {
  id: RAIL_DEPOT_ID,
  kind: 'rail_depot' as const,
  tile: { x: 6, y: 6 },
  orientation: 0 as const,
  tiles: [{ x: 6, y: 6 }],
};

function makePlayerState(): GameState {
  return {
    version: 8,
    seed: 1,
    mapSize: 16,
    heights: new Array(256).fill(1),
    roads: new Array(256).fill(true),
    money: SETTINGS.startingMoney,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 1,
    industries: [],
    towns: [],
    depots: [{ id: ROAD_DEPOT_ID, tile: { x: 4, y: 4 }, orientation: 0 }],
    stations: [],
    truck: null,
    company: {
      id: 1,
      name: 'Tycoon Transport',
      cash: SETTINGS.startingMoney,
      debt: 0,
      stats: {},
    },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
  };
}

function smallTruckType() {
  const type = FLEET_VEHICLE_REGISTRY.byId.get('small_truck');
  if (!type) throw new Error('small_truck type is missing.');
  return type;
}

function snapshot(company: RivalCompanyState): string {
  return JSON.stringify(company);
}

function richRival(): RivalCompanyState {
  const company = createRivalCompany({ id: 2, name: 'Rival Freight', startingCash: 20_000 });
  const route = addRivalRoute(company, {
    name: 'Flour Shuttle',
    transport: 'truck',
    orders: [
      { stopId: 101, tile: { x: 2, y: 2 } },
      { stopId: 102, tile: { x: 8, y: 2 }, load: 'full' },
      { stopId: 103, tile: { x: 8, y: 5 }, load: 'wait', waitTicks: 4, cargoId: 'flour' },
    ],
  });
  if (!route.ok) throw new Error(route.error);
  const bought = buyRivalVehicle(company, {
    transport: 'truck',
    typeId: 'small_truck',
    routeId: route.route.id,
    tile: { x: 2, y: 2 },
  });
  if (!bought.ok) throw new Error(bought.error);
  const delivered = recordRivalDelivery(company, {
    vehicleId: bought.vehicle.id,
    cargoId: 'flour',
    amount: 5,
    distanceTiles: 9,
    tripTicks: 4,
  });
  if (!delivered.ok) throw new Error(delivered.error);
  const borrowed = borrowRivalLoan(company, { amount: 3_000 });
  if (!borrowed.ok) throw new Error(borrowed.error);
  const day = advanceRivalDay(company);
  if (!day.ok) throw new Error(day.error);
  return company;
}

describe('RIV-001 rival company state and same-rules economy', () => {
  test('create starts with player cash and holds cash, vehicles, routes, ledger and debt', () => {
    const player = makePlayerState();
    const rival = createRivalCompany({ id: 2, name: 'Rival Freight' });
    expect(rival).toEqual({
      id: 2,
      name: 'Rival Freight',
      cash: SETTINGS.startingMoney,
      debt: 0,
      day: 0,
      nextId: 1,
      vehicles: [],
      routes: [],
      ledger: [],
    });
    expect(rival.cash).toBe(player.money);
    expect(player.company.cash).toBe(rival.cash);
    expect(validateRivalCompany(rival)).toEqual([]);

    const custom = createRivalCompany({
      id: 7,
      name: '  Lakeside Haulage  ',
      startingCash: 12_000,
      startingDebt: 2_500,
      day: 4,
      nextId: 10,
    });
    expect(custom.name).toBe('Lakeside Haulage');
    expect(custom.cash).toBe(12_000);
    expect(custom.debt).toBe(2_500);
    expect(custom.day).toBe(4);
    expect(custom.nextId).toBe(10);
    expect(validateRivalCompany(custom)).toEqual([]);

    const badInputs: unknown[] = [
      null,
      { id: 0, name: 'Bad' },
      { id: 1.5, name: 'Bad' },
      { id: 2, name: '' },
      { id: 2, name: '   ' },
      { id: 2, name: 'Bad', startingCash: -1 },
      { id: 2, name: 'Bad', startingCash: 10.5 },
      { id: 2, name: 'Bad', startingCash: Number.NaN },
      { id: 2, name: 'Bad', startingDebt: -1 },
      { id: 2, name: 'Bad', startingDebt: 1.5 },
      { id: 2, name: 'Bad', day: -1 },
      { id: 2, name: 'Bad', day: 1.5 },
      { id: 2, name: 'Bad', nextId: 0 },
      { id: 2, name: 'Bad', nextId: 2.5 },
    ];
    for (const input of badInputs) {
      expect(() => createRivalCompany(input as never)).toThrow();
    }
  });

  test('routes use shared route/order rules and IDs from nextId', () => {
    const company = createRivalCompany({ id: 2, name: 'Route Rival' });
    const first = addRivalRoute(company, {
      name: 'Flour Shuttle',
      transport: 'truck',
      orders: [
        { stopId: 101, tile: { x: 1, y: 2 } },
        { stopId: 102, tile: { x: 3, y: 4 }, load: 'wait', waitTicks: 5, cargoId: 'flour' },
      ],
    });
    expect(first).toEqual({
      ok: true,
      route: {
        id: 1,
        name: 'Flour Shuttle',
        transport: 'truck',
        groupId: null,
        orders: [
          {
            id: 2,
            stopId: 101,
            tile: { x: 1, y: 2 },
            load: 'load',
            status: 'active',
            ghostTicks: 0,
            waitTicks: 0,
            cargoId: null,
          },
          {
            id: 3,
            stopId: 102,
            tile: { x: 3, y: 4 },
            load: 'wait',
            status: 'active',
            ghostTicks: 0,
            waitTicks: 5,
            cargoId: 'flour',
          },
        ],
      },
    });
    expect(company.nextId).toBe(4);

    const empty = addRivalRoute(company, { name: 'Empty Train Plan', transport: 'train' });
    expect(empty.ok).toBe(true);
    if (empty.ok) {
      expect(empty.route.id).toBe(4);
      expect(empty.route.orders).toEqual([]);
      expect(empty.route.groupId).toBeNull();
    }
    expect(company.nextId).toBe(5);
    for (const transport of ['plane', 'boat'] as const) {
      const result = addRivalRoute(company, { name: `${transport} plan`, transport });
      expect(result.ok).toBe(true);
    }
    expect(company.routes.length).toBe(4);
    expect(validateRivalCompany(company)).toEqual([]);

    const before = snapshot(company);
    const badRoutes: unknown[] = [
      null,
      { name: '', transport: 'truck' },
      { name: '  ', transport: 'truck' },
      { name: 'Bad', transport: 'rocket' },
      { name: 'Bad', transport: 'truck', orders: 'nope' },
      { name: 'Bad', transport: 'truck', orders: [null] },
      { name: 'Bad', transport: 'truck', orders: [{ stopId: 0, tile: { x: 1, y: 1 } }] },
      { name: 'Bad', transport: 'truck', orders: [{ stopId: 1.5, tile: { x: 1, y: 1 } }] },
      { name: 'Bad', transport: 'truck', orders: [{ stopId: 1, tile: { x: -1, y: 1 } }] },
      { name: 'Bad', transport: 'truck', orders: [{ stopId: 1, tile: { x: 1, y: 2.5 } }] },
      {
        name: 'Bad',
        transport: 'truck',
        orders: [{ stopId: 1, tile: { x: 1, y: 1 }, load: 'teleport' }],
      },
      {
        name: 'Bad',
        transport: 'truck',
        orders: [{ stopId: 1, tile: { x: 1, y: 1 }, load: 'wait' }],
      },
      {
        name: 'Bad',
        transport: 'truck',
        orders: [{ stopId: 1, tile: { x: 1, y: 1 }, load: 'load', waitTicks: 2 }],
      },
      {
        name: 'Bad',
        transport: 'truck',
        orders: [{ stopId: 1, tile: { x: 1, y: 1 }, cargoId: '' }],
      },
    ];
    for (const input of badRoutes) {
      const result = addRivalRoute(company, input as never);
      expect(result.ok).toBe(false);
      expect(snapshot(company)).toBe(before);
    }
  });

  test('vehicle buys and sells use the same costs and checks as the player fleet', () => {
    const rival = createRivalCompany({ id: 2, name: 'Truck Rival' });
    const bought = buyRivalVehicle(rival, {
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: 2, y: 2 },
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    expect(bought.cost).toBe(3_000);
    expect(bought.vehicle.id).toBe(1);
    expect(bought.vehicle.units).toEqual([
      { id: 2, typeId: 'small_truck', condition: 1, mileage: 0, ageTicks: 0, cargo: null },
    ]);
    expect(bought.vehicle.transport).toBe('truck');
    expect(bought.vehicle.typeId).toBe('small_truck');
    expect(bought.vehicle.tile).toEqual({ x: 2, y: 2 });
    expect(bought.vehicle.routeId).toBeNull();
    expect(bought.vehicle.groupId).toBeNull();
    expect(bought.vehicle.currentOrder).toBe(-1);
    expect(bought.vehicle.status).toBe('idle');
    expect(bought.ledgerEntry).toEqual({
      id: 3,
      day: 0,
      category: 'vehicle_purchase',
      amount: -3_000,
      refId: 1,
      note: DEFAULT_LEDGER_NOTES.vehicle_purchase,
    });
    expect(rival.cash).toBe(47_000);
    expect(rival.nextId).toBe(4);
    expect(validateRivalCompany(rival)).toEqual([]);

    // Same buy for the player: same cost, same default name and same unit types.
    const player = makePlayerState();
    const playerBuy = buyVehicle(player, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: ROAD_DEPOT_ID,
    });
    expect(playerBuy.ok).toBe(true);
    expect(SETTINGS.startingMoney - player.money).toBe(bought.cost);
    expect(player.vehicles.length).toBe(1);
    expect(player.vehicles[0].name).toBe(bought.vehicle.name);
    expect(player.vehicles[0].units[0].typeId).toBe(bought.vehicle.units[0].typeId);

    // Fresh resale: rival and player both get the shared ECO-004 resale value.
    const quote = quoteVehicleResale(bought.vehicle);
    expect(quote.ok).toBe(true);
    const playerSell = sellVehicleWithResale(player, {
      vehicleId: player.vehicles[0].id,
      depotId: ROAD_DEPOT_ID,
    });
    expect(playerSell.ok).toBe(true);
    const sold = sellRivalVehicle(rival, { vehicleId: bought.vehicle.id });
    expect(sold.ok).toBe(true);
    if (sold.ok) {
      expect(sold.resale).toBe(3_000);
      expect(sold.vehicle.name).toBe(bought.vehicle.name);
      expect(sold.ledgerEntry).toEqual({
        id: 4,
        day: 0,
        category: 'vehicle_sale',
        amount: 3_000,
        refId: 1,
        note: `Sold ${bought.vehicle.name}`,
      });
    }
    if (quote.ok) expect(playerSell.resale).toBe(quote.resale);
    expect(playerSell.resale).toBe(3_000);
    expect(player.money).toBe(50_000);
    expect(rival.cash).toBe(50_000);
    expect(rival.vehicles).toEqual([]);
    expect(rival.ledger.map((e) => e.category)).toEqual(['vehicle_purchase', 'vehicle_sale']);
    expect(ledgerTotals(rival.ledger)).toEqual({ count: 2, income: 3_000, expenses: 3_000, net: 0 });
    expect(reconcileCash(rival.ledger, SETTINGS.startingMoney, rival.cash).balanced).toBe(true);

    // Train consist: locomotive plus wagon prices and shared draft rules.
    const railRival = createRivalCompany({ id: 3, name: 'Rail Rival' });
    const train = buyRivalVehicle(railRival, {
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
      tile: { x: 3, y: 3 },
    });
    expect(train.ok).toBe(true);
    if (train.ok) {
      expect(train.cost).toBe(8_000 + 2_200 + 2_400);
      expect(train.vehicle.units.map((u) => u.typeId)).toEqual([
        'yard_shunter',
        'open_wagon',
        'van_wagon',
      ]);
      expect(train.vehicle.id).toBe(1);
      expect(train.vehicle.units.map((u) => u.id)).toEqual([2, 3, 4]);
      expect(train.ledgerEntry.id).toBe(5);
    }
    const trainPlayer = makePlayerState();
    const playerTrain = buyVehicle(
      trainPlayer,
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'van_wagon'],
        depotId: RAIL_DEPOT_ID,
      },
      { fleetDepots: [RAIL_DEPOT] },
    );
    expect(playerTrain.ok).toBe(true);
    expect(SETTINGS.startingMoney - trainPlayer.money).toBe(12_600);
    expect(trainPlayer.vehicles[0].units.map((u) => u.typeId)).toEqual([
      'yard_shunter',
      'open_wagon',
      'van_wagon',
    ]);

    // Failure cases change nothing and return the same cost when funds are short.
    const poor = createRivalCompany({ id: 4, name: 'Poor Rival', startingCash: 2_999 });
    const beforePoor = snapshot(poor);
    const poorBuy = buyRivalVehicle(poor, { transport: 'truck', typeId: 'small_truck' });
    expect(poorBuy).toEqual({ ok: false, error: 'Not enough money for a truck.', cost: 3_000 });
    expect(snapshot(poor)).toBe(beforePoor);

    const exact = createRivalCompany({ id: 5, name: 'Exact Rival', startingCash: 3_000 });
    expect(buyRivalVehicle(exact, { transport: 'truck', typeId: 'small_truck' }).ok).toBe(true);
    expect(exact.cash).toBe(0);
    const beforeExact = snapshot(exact);
    const second = buyRivalVehicle(exact, { transport: 'truck', typeId: 'small_truck' });
    expect(second).toEqual({ ok: false, error: 'Not enough money for a truck.', cost: 3_000 });
    expect(snapshot(exact)).toBe(beforeExact);

    const check = createRivalCompany({ id: 6, name: 'Check Rival' });
    const trainRoute = addRivalRoute(check, { name: 'Rail Line', transport: 'train' });
    expect(trainRoute.ok).toBe(true);
    const routeId = trainRoute.ok ? trainRoute.route.id : 1;
    const beforeCheck = snapshot(check);
    const badBuys: unknown[] = [
      null,
      { transport: 'truck', typeId: 'no_such_truck' },
      { transport: 'truck', typeId: 'open_wagon' },
      { transport: 'train', typeId: 'small_truck' },
      { transport: 'truck', typeId: 'small_truck', wagonTypeIds: ['open_wagon'] },
      {
        transport: 'train',
        typeId: 'yard_shunter',
        wagonTypeIds: ['open_wagon', 'open_wagon', 'open_wagon', 'open_wagon'],
      },
      { transport: 'truck', typeId: 'small_truck', routeId: routeId },
      { transport: 'truck', typeId: 'small_truck', routeId: 999 },
      { transport: 'truck', typeId: 'small_truck', tile: { x: -1, y: 0 } },
      { transport: 'truck', typeId: 'small_truck', note: 'x'.repeat(201) },
      { transport: 'rocket', typeId: 'small_truck' },
    ];
    for (const request of badBuys) {
      const result = buyRivalVehicle(check, request as never);
      expect(result.ok).toBe(false);
      expect(snapshot(check)).toBe(beforeCheck);
    }

    const beforeSell = snapshot(rival);
    expect(sellRivalVehicle(rival, { vehicleId: 999 }).ok).toBe(false);
    expect(sellRivalVehicle(rival, { vehicleId: 0 }).ok).toBe(false);
    expect(sellRivalVehicle(rival, { vehicleId: 1 }).ok).toBe(false);
    expect(sellRivalVehicle(rival, null as never).ok).toBe(false);
    expect(snapshot(rival)).toBe(beforeSell);
  });

  test('AI ledger parity with the player across buy, delivery, loan, running cost and sell', () => {
    const player = makePlayerState();
    const rival = createRivalCompany({ id: 2, name: 'Rival Freight' });
    expect(rival.cash).toBe(player.money);

    // 1. Buy the same truck.
    const playerBuy = buyVehicle(player, {
      transport: 'truck',
      typeId: 'small_truck',
      depotId: ROAD_DEPOT_ID,
    });
    expect(playerBuy.ok).toBe(true);
    if (!playerBuy.ok) return;
    recordLedgerEntry(player, {
      category: 'vehicle_purchase',
      amount: -(playerBuy.cost ?? 0),
      refId: playerBuy.vehicle!.id,
    });
    const rivalBuy = buyRivalVehicle(rival, {
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: 4, y: 4 },
    });
    expect(rivalBuy.ok).toBe(true);
    if (!rivalBuy.ok) return;
    expect(rivalBuy.cost).toBe(playerBuy.cost);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);
    expect(rival.nextId).toBe(player.nextId);

    // 2. Deliver fresh general cargo: payment comes from the shared engine.
    const cargo = calculatePayment({
      cargoId: 'flour',
      amount: 4,
      distanceTiles: 10,
      tripTicks: 5,
      vehicle: { transport: 'truck', unitTypes: [smallTruckType()] },
    });
    expect(cargo.payment).toBeGreaterThan(0);
    recordDeliveryIncome(player, {
      amount: cargo.payment,
      refId: player.vehicles[0].id,
    });
    const delivery = recordRivalDelivery(rival, {
      vehicleId: rivalBuy.vehicle.id,
      cargoId: 'flour',
      amount: 4,
      distanceTiles: 10,
      tripTicks: 5,
    });
    expect(delivery.ok).toBe(true);
    if (!delivery.ok) return;
    expect(delivery.payment).toBe(cargo.payment);
    expect(delivery.result).toEqual(cargo);
    expect(delivery.ledgerEntry).not.toBeNull();
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);
    expect(rival.vehicles[0].trips).toBe(1);
    expect(rival.vehicles[0].incomeTotal).toBe(cargo.payment);

    // 3. Borrow: same loan ID and ledger entry as the player loan path.
    const playerLoanId = player.nextId++;
    const playerBorrow = recordLoanBorrowed(player, { amount: 2_000, refId: playerLoanId });
    const borrow = borrowRivalLoan(rival, { amount: 2_000 });
    expect(borrow.ok).toBe(true);
    if (!borrow.ok) return;
    expect(borrow.loanId).toBe(playerLoanId);
    expect(borrow.ledgerEntry).toEqual(playerBorrow);
    expect(rival.debt).toBe(2_000);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);

    // 4. Day rollover: same daily running cost as the player's vehicle type cost.
    const daily = getRunningCostPerDay(smallTruckType());
    expect(daily).toBe(2);
    player.day = 1;
    const playerRunning = recordRunningCost(player, {
      amount: daily,
      refId: player.vehicles[0].id,
    });
    // RIV-013: debt pays daily interest at the player loan rule. Rival debt is one
    // aggregate balance, so the entry references the company id; the player copy uses the
    // same reference for parity.
    const dailyInterest = Math.max(1, Math.round(2_000 * LOAN_RULES.dailyInterestRate));
    const playerInterest = recordLoanInterest(player, {
      amount: dailyInterest,
      refId: rival.id,
      note: 'Daily loan interest',
    });
    const day = advanceRivalDay(rival);
    expect(day.ok).toBe(true);
    if (!day.ok) return;
    expect(day.day).toBe(1);
    expect(day.totalCost).toBe(daily);
    expect(day.interestCost).toBe(dailyInterest);
    expect(day.entries.length).toBe(2);
    expect(day.entries[0]).toEqual(playerRunning);
    expect(day.entries[1]).toEqual(playerInterest);
    expect(day.entries[1].category).toBe('loan_interest');
    expect(day.entries[1].refId).toBe(rival.id);
    expect(rival.vehicles[0].runningCostTotal).toBe(daily);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);

    // 5. Repay with a known loan ID, then repay the rest without one.
    const playerFirstRepay = recordLoanRepayment(player, { amount: 1_500, refId: playerLoanId });
    const firstRepay = repayRivalLoan(rival, { amount: 1_500, loanId: playerLoanId });
    expect(firstRepay.ok).toBe(true);
    if (!firstRepay.ok) return;
    expect(firstRepay.ledgerEntry).toEqual(playerFirstRepay);
    expect(rival.debt).toBe(500);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);

    const playerRef = player.nextId++;
    const playerLastRepay = recordLoanRepayment(player, { amount: 500, refId: playerRef });
    const lastRepay = repayRivalLoan(rival, { amount: 500 });
    expect(lastRepay.ok).toBe(true);
    if (!lastRepay.ok) return;
    expect(lastRepay.ledgerEntry).toEqual(playerLastRepay);
    expect(rival.debt).toBe(0);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);
    expect(rival.nextId).toBe(player.nextId);

    // 6. Sell: same resale credit and vehicle_sale ledger entry as the player action.
    const playerSell = sellVehicleWithResale(player, {
      vehicleId: player.vehicles[0].id,
      depotId: ROAD_DEPOT_ID,
    });
    expect(playerSell.ok).toBe(true);
    const rivalSell = sellRivalVehicle(rival, { vehicleId: rivalBuy.vehicle.id });
    expect(rivalSell.ok).toBe(true);
    if (!rivalSell.ok) return;
    expect(rivalSell.resale).toBe(playerSell.resale);
    expect(rivalSell.ledgerEntry).toEqual(playerSell.ledgerEntry ?? null);
    expect(rival.ledger).toEqual(player.ledger);
    expect(rival.cash).toBe(player.money);

    expect(rival.ledger.map((entry) => entry.category)).toEqual([
      'vehicle_purchase',
      'delivery',
      'loan_received',
      'running_cost',
      'loan_interest',
      'loan_repayment',
      'loan_repayment',
      'vehicle_sale',
    ]);
    expect(ledgerTotals(rival.ledger)).toEqual(ledgerTotals(player.ledger));
    expect(reconcileCash(rival.ledger, SETTINGS.startingMoney, rival.cash).balanced).toBe(true);
    expect(reconcileCash(player.ledger, SETTINGS.startingMoney, player.money).balanced).toBe(true);
    expect(validateLedger(rival.ledger, rival.nextId)).toEqual([]);
    expect(validateRivalCompany(rival)).toEqual([]);
  });

  test('train and multi-unit running costs use the same per-unit cost rule', () => {
    const rival = createRivalCompany({ id: 3, name: 'Rail Rival' });
    const bought = buyRivalVehicle(rival, {
      transport: 'train',
      typeId: 'yard_shunter',
      wagonTypeIds: ['open_wagon', 'van_wagon'],
      tile: { x: 3, y: 3 },
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;
    expect(bought.cost).toBe(12_600);
    expect(rival.cash).toBe(37_400);

    const daily =
      getRunningCostPerDay(FLEET_VEHICLE_REGISTRY.byId.get('yard_shunter')!) +
      getRunningCostPerDay(FLEET_VEHICLE_REGISTRY.byId.get('open_wagon')!) +
      getRunningCostPerDay(FLEET_VEHICLE_REGISTRY.byId.get('van_wagon')!);
    expect(daily).toBeCloseTo(6.7, 10);
    const day = advanceRivalDay(rival);
    expect(day.ok).toBe(true);
    if (!day.ok) return;
    expect(day.totalCost).toBeCloseTo(daily, 10);
    expect(day.entries.length).toBe(1);
    expect(day.entries[0].category).toBe('running_cost');
    expect(day.entries[0].refId).toBe(bought.vehicle.id);
    expect(day.entries[0].day).toBe(1);
    expect(day.entries[0].note).toBe(DEFAULT_LEDGER_NOTES.running_cost);
    expect(day.entries[0].amount).toBeCloseTo(-daily, 10);
    expect(rival.vehicles[0].runningCostTotal).toBeCloseTo(daily, 10);
    expect(rival.cash).toBeCloseTo(37_400 - daily, 10);

    // A fresh train sells for its full purchase price, same resale model.
    const quote = quoteVehicleResale(bought.vehicle);
    expect(quote.ok).toBe(true);
    if (quote.ok) expect(quote.resale).toBe(12_600);
    const sold = sellRivalVehicle(rival, { vehicleId: bought.vehicle.id });
    expect(sold.ok).toBe(true);
    if (!sold.ok) return;
    expect(sold.resale).toBe(12_600);
    expect(rival.cash).toBeCloseTo(50_000 - daily, 10);
  });

  test('delivery payments follow CRG-010 and spoiled cargo pays zero without a ledger line', () => {
    const rival = createRivalCompany({ id: 2, name: 'Delivery Rival' });
    const bought = buyRivalVehicle(rival, { transport: 'truck', typeId: 'small_truck' });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;

    // Unsuitable cargo gets the shared suitability multiplier, not a rival bonus.
    const heavyExpected = calculatePayment({
      cargoId: 'machinery',
      amount: 6,
      distanceTiles: 12,
      tripTicks: 0,
      vehicle: { transport: 'truck', unitTypes: [smallTruckType()] },
    });
    expect(heavyExpected.suitable).toBe(false);
    expect(heavyExpected.suitabilityMultiplier).toBe(0.5);
    const heavy = recordRivalDelivery(rival, {
      vehicleId: bought.vehicle.id,
      cargoId: 'machinery',
      amount: 6,
      distanceTiles: 12,
      tripTicks: 0,
    });
    expect(heavy.ok).toBe(true);
    if (!heavy.ok) return;
    expect(heavy.payment).toBe(heavyExpected.payment);
    expect(heavy.result).toEqual(heavyExpected);
    expect(heavy.ledgerEntry?.category).toBe('delivery');
    expect(heavy.ledgerEntry?.amount).toBe(heavyExpected.payment);
    expect(heavy.ledgerEntry?.refId).toBe(bought.vehicle.id);
    expect(heavy.ledgerEntry?.note).toBe(DEFAULT_LEDGER_NOTES.delivery);
    expect(rival.cash).toBe(47_000 + heavyExpected.payment);

    // Spoiled cargo: freshness is 0, payment is 0, no income line, trip still counted.
    const before = snapshot(rival);
    const spoiled = recordRivalDelivery(rival, {
      vehicleId: bought.vehicle.id,
      cargoId: 'flour',
      amount: 5,
      distanceTiles: 10,
      tripTicks: 0,
      ageTicks: 1_000_000,
    });
    expect(spoiled.ok).toBe(true);
    if (!spoiled.ok) return;
    expect(spoiled.payment).toBe(0);
    expect(spoiled.result.freshnessFactor).toBe(0);
    expect(spoiled.ledgerEntry).toBeNull();
    const after = JSON.parse(snapshot(rival)) as RivalCompanyState;
    const beforeState = JSON.parse(before) as RivalCompanyState;
    expect(after.cash).toBe(beforeState.cash);
    expect(after.ledger).toEqual(beforeState.ledger);
    expect(after.nextId).toBe(beforeState.nextId);
    expect(after.vehicles[0].trips).toBe(beforeState.vehicles[0].trips + 1);
    expect(after.vehicles[0].incomeTotal).toBe(beforeState.vehicles[0].incomeTotal);
    expect(validateRivalCompany(rival)).toEqual([]);

    const unchanged = snapshot(rival);
    const badDeliveries: unknown[] = [
      null,
      { vehicleId: 999, cargoId: 'flour', amount: 1, distanceTiles: 1, tripTicks: 0 },
      { vehicleId: 0, cargoId: 'flour', amount: 1, distanceTiles: 1, tripTicks: 0 },
      { vehicleId: bought.vehicle.id, cargoId: 'unobtainium', amount: 1, distanceTiles: 1, tripTicks: 0 },
      { vehicleId: bought.vehicle.id, cargoId: 'flour', amount: 0, distanceTiles: 1, tripTicks: 0 },
      { vehicleId: bought.vehicle.id, cargoId: 'flour', amount: 1, distanceTiles: -1, tripTicks: 0 },
      { vehicleId: bought.vehicle.id, cargoId: 'flour', amount: 1, distanceTiles: 1, tripTicks: 1.5 },
      {
        vehicleId: bought.vehicle.id,
        cargoId: 'flour',
        amount: 1,
        distanceTiles: 1,
        tripTicks: 0,
        note: 'x'.repeat(201),
      },
    ];
    for (const request of badDeliveries) {
      const result = recordRivalDelivery(rival, request as never);
      expect(result.ok).toBe(false);
      expect(snapshot(rival)).toBe(unchanged);
    }
  });

  test('loans and debt follow the same cash and ledger rules with no hidden grants', () => {
    const rival = createRivalCompany({ id: 2, name: 'Loan Rival', startingCash: 1_000 });
    const borrowed = borrowRivalLoan(rival, { amount: 5_000 });
    expect(borrowed.ok).toBe(true);
    if (!borrowed.ok) return;
    expect(borrowed.loanId).toBe(1);
    expect(borrowed.ledgerEntry).toEqual({
      id: 2,
      day: 0,
      category: 'loan_received',
      amount: 5_000,
      refId: 1,
      note: DEFAULT_LEDGER_NOTES.loan_received,
    });
    expect(rival.cash).toBe(6_000);
    expect(rival.debt).toBe(5_000);
    expect(rival.cash - rival.debt).toBe(1_000);

    const repaid = repayRivalLoan(rival, { amount: 5_000, loanId: 1 });
    expect(repaid.ok).toBe(true);
    if (!repaid.ok) return;
    expect(repaid.ledgerEntry).toEqual({
      id: 3,
      day: 0,
      category: 'loan_repayment',
      amount: -5_000,
      refId: 1,
      note: DEFAULT_LEDGER_NOTES.loan_repayment,
    });
    expect(rival.cash).toBe(1_000);
    expect(rival.debt).toBe(0);
    expect(rival.cash - rival.debt).toBe(1_000);
    expect(validateRivalCompany(rival)).toEqual([]);

    const before = snapshot(rival);
    const badRepays: unknown[] = [
      null,
      { amount: 0 },
      { amount: -1 },
      { amount: 1.5 },
      { amount: 1 },
      { amount: 1, loanId: 0 },
      { amount: 1, note: 'x'.repeat(201) },
    ];
    for (const request of badRepays) {
      expect(repayRivalLoan(rival, request as never).ok).toBe(false);
      expect(snapshot(rival)).toBe(before);
    }
    const badBorrows: unknown[] = [
      null,
      { amount: 0 },
      { amount: -5 },
      { amount: 5.5 },
      { amount: Number.NaN },
      { amount: 10, note: 42 },
      { amount: 10, note: 'x'.repeat(201) },
    ];
    for (const request of badBorrows) {
      expect(borrowRivalLoan(rival, request as never).ok).toBe(false);
      expect(snapshot(rival)).toBe(before);
    }

    // Cannot repay more than the debt, or more cash than the company has.
    const debtor = createRivalCompany({ id: 3, name: 'Debtor', startingCash: 10, startingDebt: 100 });
    const debtorBefore = snapshot(debtor);
    const overDebt = repayRivalLoan(debtor, { amount: 101 });
    expect(overDebt.ok).toBe(false);
    expect(snapshot(debtor)).toBe(debtorBefore);
    const shortCash = repayRivalLoan(debtor, { amount: 50 });
    expect(shortCash.ok).toBe(false);
    expect(snapshot(debtor)).toBe(debtorBefore);
  });

  test('company state saves and loads with version checks and deep copies', () => {
    const rival = richRival();
    expect(validateRivalCompany(rival)).toEqual([]);
    expect(rival.vehicles.length).toBe(1);
    expect(rival.routes.length).toBe(1);
    expect(rival.ledger.length).toBeGreaterThan(0);
    expect(rival.debt).toBe(3_000);
    expect(rival.day).toBe(1);

    const save = saveRivalCompany(rival);
    expect(save.version).toBe(RIVAL_COMPANY_SAVE_VERSION);
    expect(save.company).toEqual(rival);
    expect(save.company).not.toBe(rival);
    expect(save.company.vehicles).not.toBe(rival.vehicles);
    expect(save.company.routes[0].orders).not.toBe(rival.routes[0].orders);
    expect(save.company.ledger).not.toBe(rival.ledger);

    const text = JSON.stringify(save);
    const loaded = loadRivalCompany(JSON.parse(text));
    expect(loaded).toEqual(rival);
    expect(loaded).not.toBe(save.company);
    expect(loaded.routes[0].orders).not.toBe(save.company.routes[0].orders);
    expect(validateRivalCompany(loaded)).toEqual([]);
    expect(validateLedger(loaded.ledger, loaded.nextId)).toEqual([]);
    expect(reconcileCash(loaded.ledger, 20_000, loaded.cash).balanced).toBe(true);

    // Changes to the saved or loaded copy never touch the live company.
    save.company.cash = 999_999;
    save.company.vehicles.length = 0;
    save.company.routes[0].name = 'Changed';
    save.company.ledger[0].amount = 123;
    expect(rival.cash).not.toBe(999_999);
    expect(rival.vehicles.length).toBe(1);
    expect(rival.routes[0].name).toBe('Flour Shuttle');
    expect(rival.ledger[0].amount).not.toBe(123);

    // Operations after loading behave exactly like the saved state.
    const loadedFresh = loadRivalCompany(JSON.parse(text));
    const loadedDay = advanceRivalDay(loadedFresh);
    expect(loadedDay.ok).toBe(true);
    const liveCopy = loadRivalCompany(JSON.parse(text));
    const liveDay = advanceRivalDay(liveCopy);
    expect(loadedDay).toEqual(liveDay);
    expect(loadedFresh).toEqual(liveCopy);

    // List save/load keeps unique company IDs and deep copies.
    const second = createRivalCompany({ id: 3, name: 'Second Rival', startingCash: 5_000 });
    const listSave = saveRivalCompanies([rival, second]);
    expect(listSave.version).toBe(RIVAL_COMPANY_SAVE_VERSION);
    expect(listSave.companies).toEqual([rival, second]);
    const loadedList = loadRivalCompanies(JSON.parse(JSON.stringify(listSave)));
    expect(loadedList).toEqual([rival, second]);
    expect(loadedList[0]).not.toBe(rival);
    expect(() => saveRivalCompanies([rival, { ...second, id: rival.id }])).toThrow();
    expect(() =>
      loadRivalCompanies({
        version: RIVAL_COMPANY_SAVE_VERSION,
        companies: [rival, { ...second, id: rival.id }],
      }),
    ).toThrow();

    // Wrong versions and corrupt payloads are rejected.
    expect(() => loadRivalCompany(null)).toThrow();
    expect(() => loadRivalCompany({ version: 999, company: rival })).toThrow();
    expect(() => loadRivalCompany({ version: RIVAL_COMPANY_SAVE_VERSION })).toThrow();
    const corrupt = JSON.parse(text) as { version: number; company: RivalCompanyState };
    corrupt.company.debt = -1;
    expect(() => loadRivalCompany(corrupt)).toThrow();
    expect(() => loadRivalCompanies(null)).toThrow();
    expect(() => loadRivalCompanies({ version: 999, companies: [] })).toThrow();
    expect(() => loadRivalCompanies({ version: RIVAL_COMPANY_SAVE_VERSION })).toThrow();
    expect(() => loadRivalCompanies({ version: RIVAL_COMPANY_SAVE_VERSION, companies: 'nope' })).toThrow();
    expect(() =>
      loadRivalCompanies({ version: RIVAL_COMPANY_SAVE_VERSION, companies: [{ ...rival, name: '' }] }),
    ).toThrow();

    const invalid = JSON.parse(JSON.stringify(rival)) as RivalCompanyState;
    invalid.name = '';
    expect(() => saveRivalCompany(invalid)).toThrow();
  });

  test('validateRivalCompany catches corrupt state and the nextId/id rules', () => {
    const base = richRival();
    expect(validateRivalCompany(base)).toEqual([]);
    expect(validateRivalCompany(null)).toEqual(['Rival company must be an object.']);

    const corrupt: Array<{ label: string; change: (copy: any) => void }> = [
      { label: 'id', change: (copy) => (copy.id = 0) },
      { label: 'name empty', change: (copy) => (copy.name = '') },
      { label: 'name blank', change: (copy) => (copy.name = '   ') },
      { label: 'cash NaN', change: (copy) => (copy.cash = Number.NaN) },
      { label: 'cash text', change: (copy) => (copy.cash = '500') },
      { label: 'debt negative', change: (copy) => (copy.debt = -1) },
      { label: 'debt infinite', change: (copy) => (copy.debt = Number.POSITIVE_INFINITY) },
      { label: 'day fractional', change: (copy) => (copy.day = 1.5) },
      { label: 'day negative', change: (copy) => (copy.day = -1) },
      { label: 'nextId zero', change: (copy) => (copy.nextId = 0) },
      { label: 'vehicles type', change: (copy) => (copy.vehicles = {}) },
      { label: 'routes type', change: (copy) => (copy.routes = 'none') },
      { label: 'ledger type', change: (copy) => (copy.ledger = []) && (copy.ledger = {}) },
      {
        label: 'nextId too small',
        change: (copy) => {
          copy.nextId = 2;
        },
      },
      {
        label: 'ledger unknown category',
        change: (copy) => {
          copy.ledger[0].category = 'magic';
        },
      },
      {
        label: 'ledger wrong sign',
        change: (copy) => {
          copy.ledger[0].category = 'vehicle_purchase';
          copy.ledger[0].amount = 100;
        },
      },
      {
        label: 'ledger decreasing day',
        change: (copy) => {
          if (copy.ledger.length > 2) {
            copy.ledger[0].day = 5;
            copy.ledger[1].day = 0;
          }
        },
      },
      {
        label: 'ledger duplicate id',
        change: (copy) => {
          copy.ledger.push({ ...copy.ledger[0] });
        },
      },
      {
        label: 'shared fleet and ledger id',
        change: (copy) => {
          copy.ledger[0].id = copy.vehicles[0].id;
          copy.nextId = 100;
        },
      },
      {
        label: 'vehicle duplicate id',
        change: (copy) => {
          copy.vehicles.push(JSON.parse(JSON.stringify(copy.vehicles[0])));
        },
      },
      {
        label: 'vehicle bad status',
        change: (copy) => {
          copy.vehicles[0].status = 'flying';
        },
      },
      {
        label: 'vehicle unknown route',
        change: (copy) => {
          copy.vehicles[0].routeId = 999;
        },
      },
      {
        label: 'route non-null group',
        change: (copy) => {
          copy.routes.push({
            id: 90,
            name: 'Grouped',
            transport: 'truck',
            orders: [],
            groupId: 1,
          });
          copy.nextId = 100;
        },
      },
      {
        label: 'route wait order with zero ticks',
        change: (copy) => {
          const order = copy.routes[0].orders.find((o: any) => o.load === 'wait');
          if (order) order.waitTicks = 0;
        },
      },
      {
        label: 'route bad stop id',
        change: (copy) => {
          copy.routes[0].orders[0].stopId = 0;
        },
      },
      {
        label: 'route order id collision with unit id',
        change: (copy) => {
          copy.routes[0].orders[0].id = copy.vehicles[0].units[0].id;
          copy.nextId = 100;
        },
      },
    ];

    for (const { label, change } of corrupt) {
      const copy = JSON.parse(JSON.stringify(base)) as RivalCompanyState;
      change(copy);
      expect(validateRivalCompany(copy).length, label).toBeGreaterThan(0);
    }
  });
});
