import { describe, expect, test } from 'bun:test';

import { CONTRACT_DEFINITIONS, getContractDefinition } from '../../src/data/economy/contracts';
import { COSTS } from '../../src/data/costs';
import { SETTINGS } from '../../src/data/settings';
import { AIRCRAFT_VEHICLE_TYPES } from '../../src/data/vehicles/aircraft';
import { SHIP_VEHICLE_TYPES } from '../../src/data/vehicles/ships';
import type { TransportKind, VehicleType } from '../../src/data/vehicles/types';
import { calculatePayment, vehicleTopSpeed } from '../../src/sim/cargo/payments';
import { companyValueBreakdown } from '../../src/sim/economy/companyValue';
import {
  ledgerTotals,
  reconcileCash,
  recordBuildExpense,
  recordDeliveryIncome,
  recordLedgerEntry,
  recordRunningCost,
  validateLedger,
} from '../../src/sim/economy/ledger';
import { accrueDailyInterest, borrowLoan } from '../../src/sim/economy/loans';
import { buyVehicle, FLEET_VEHICLE_REGISTRY } from '../../src/sim/fleet/actions';
import { getRunningCostPerDay } from '../../src/sim/fleet/stats';
import {
  addRivalRoute,
  advanceRivalDay,
  buyRivalVehicle,
  createRivalCompany,
  recordRivalDelivery,
  repayRivalLoan,
  validateRivalCompany,
  type RivalCompanyState,
} from '../../src/sim/rivals/company';
import {
  assignRivalVehicle,
  growRivalFleet,
  replaceWornRivalVehicles,
} from '../../src/sim/rivals/fleet';
import { rankLeaderboard, type LeaderboardCompanyInput } from '../../src/sim/rivals/leaderboard';
import {
  competeForContract,
  createRivalMarketState,
  marketShareView,
  recordMarketDeliveryAtTile,
  resolveContractAward,
  type MarketCompany,
  type RivalMarketState,
} from '../../src/sim/rivals/market';
import type { GameState, TileCoord } from '../../src/sim/types';
import {
  createUnlockState,
  createVehicleRegistry,
  type VehicleRegistry,
} from '../../src/sim/unlocks/registry';

const ROAD_DEPOT_ID = 9001;
const RAIL_DEPOT_ID = 9002;
const BOATYARD_ID = 9003;
const HANGAR_ID = 9004;

function buildAllTransportRegistry(): VehicleRegistry {
  const byId = new Map<string, VehicleType>();
  for (const type of FLEET_VEHICLE_REGISTRY.types) byId.set(type.id, type);
  for (const type of SHIP_VEHICLE_TYPES) byId.set(type.id, type);
  for (const type of AIRCRAFT_VEHICLE_TYPES) byId.set(type.id, type);
  return createVehicleRegistry([...byId.values()]);
}

// Real rosters: trucks and rail from FLEET_VEHICLE_REGISTRY, ships (VEH-017) and planes (VEH-018).
const ALL_TRANSPORT_REGISTRY = buildAllTransportRegistry();

const NON_ROAD_DEPOTS = [
  {
    id: RAIL_DEPOT_ID,
    kind: 'rail_depot' as const,
    tile: { x: 6, y: 6 },
    orientation: 0 as const,
    tiles: [{ x: 6, y: 6 }],
  },
  {
    id: BOATYARD_ID,
    kind: 'boatyard' as const,
    tile: { x: 7, y: 6 },
    orientation: 0 as const,
    tiles: [{ x: 7, y: 6 }],
  },
  {
    id: HANGAR_ID,
    kind: 'hangar' as const,
    tile: { x: 8, y: 6 },
    orientation: 0 as const,
    tiles: [{ x: 8, y: 6 }],
  },
];

interface ModeSpec {
  key: 'truck' | 'train' | 'boat' | 'plane';
  transport: TransportKind;
  typeId: string;
  wagonTypeIds: string[];
  cargoId: string;
  amount: number;
  distanceTiles: number;
  intervalDays: number;
}

const MODE_SPECS: Record<ModeSpec['key'], ModeSpec> = {
  truck: {
    key: 'truck',
    transport: 'truck',
    typeId: 'small_truck',
    wagonTypeIds: [],
    cargoId: 'grain',
    amount: 8,
    distanceTiles: 16,
    intervalDays: 2,
  },
  train: {
    key: 'train',
    transport: 'train',
    typeId: 'yard_shunter',
    wagonTypeIds: ['open_wagon'],
    cargoId: 'grain',
    amount: 20,
    distanceTiles: 30,
    intervalDays: 3,
  },
  boat: {
    key: 'boat',
    transport: 'boat',
    typeId: 'river_barge',
    wagonTypeIds: [],
    cargoId: 'goods',
    amount: 10,
    distanceTiles: 28,
    intervalDays: 2,
  },
  plane: {
    key: 'plane',
    transport: 'plane',
    typeId: 'sky_hopper',
    wagonTypeIds: [],
    cargoId: 'mail',
    amount: 10,
    distanceTiles: 40,
    intervalDays: 4,
  },
};

function makePlayerState(): GameState {
  return {
    version: 8,
    seed: 1,
    mapSize: 16,
    heights: new Array<number>(256).fill(1),
    roads: new Array<boolean>(256).fill(true),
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

// Truck lane world for the RIV-013 infrastructure fairness check: land with one road
// row at y=10 and a farm to mill lane, matching the QA-004 soak world.
function makeRivalBuildWorld(): GameState {
  const size = 30;
  const heights = new Array<number>(size * size).fill(1);
  const roads = new Array<boolean>(size * size).fill(false);
  for (let x = 0; x < size; x++) roads[10 * size + x] = true;
  const rect = (x: number, y: number): TileCoord[] => [
    { x, y },
    { x: x + 1, y },
    { x, y: y + 1 },
    { x: x + 1, y: y + 1 },
  ];
  const money = SETTINGS.startingMoney;
  return {
    version: 12,
    seed: 1,
    mapSize: size,
    heights,
    roads,
    money,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [
      { id: 1, typeId: 'farm', tile: { x: 2, y: 5 }, rotation: 0, tiles: rect(2, 5), stock: 0, inputStock: 0 },
      { id: 2, typeId: 'mill', tile: { x: 21, y: 5 }, rotation: 0, tiles: rect(21, 5), stock: 0, inputStock: 0 },
    ],
    towns: [],
    depots: [],
    stations: [],
    truck: null,
    company: { id: 1, name: 'Tycoon Transport', cash: money, debt: 0, stats: {} },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  };
}

function typeOf(typeId: string): VehicleType {
  const type = ALL_TRANSPORT_REGISTRY.byId.get(typeId);
  if (!type) throw new Error(`Vehicle type missing from registry: ${typeId}.`);
  return type;
}

function unitTypeIds(spec: ModeSpec): string[] {
  return [spec.typeId, ...spec.wagonTypeIds];
}

function unitTypesFor(spec: ModeSpec): VehicleType[] {
  return unitTypeIds(spec).map(typeOf);
}

function purchaseCostFor(spec: ModeSpec): number {
  return unitTypesFor(spec).reduce((sum, type) => sum + type.purchaseCost, 0);
}

function dailyCostFor(spec: ModeSpec): number {
  const total = unitTypesFor(spec).reduce((sum, type) => sum + getRunningCostPerDay(type), 0);
  return Math.round(total * 100) / 100;
}

function depotIdFor(transport: TransportKind): number {
  switch (transport) {
    case 'truck':
      return ROAD_DEPOT_ID;
    case 'train':
      return RAIL_DEPOT_ID;
    case 'boat':
      return BOATYARD_ID;
    case 'plane':
      return HANGAR_ID;
    default:
      throw new Error(`Unknown transport: ${String(transport)}.`);
  }
}

function tripTicksFor(spec: ModeSpec): number {
  const speed = vehicleTopSpeed({ transport: spec.transport, unitTypes: unitTypesFor(spec) });
  return Math.max(1, Math.ceil((spec.distanceTiles / speed) * SETTINGS.ticksPerSecond));
}

function expectedPaymentFor(spec: ModeSpec): number {
  return calculatePayment({
    cargoId: spec.cargoId,
    amount: spec.amount,
    distanceTiles: spec.distanceTiles,
    tripTicks: tripTicksFor(spec),
    vehicle: { transport: spec.transport, unitTypes: unitTypesFor(spec) },
  }).payment;
}

function wagonsFor(spec: ModeSpec): string[] | undefined {
  return spec.wagonTypeIds.length > 0 ? spec.wagonTypeIds : undefined;
}

function carryingCapacityFor(spec: ModeSpec): number {
  // Cargo class comes from the simulator cargo catalog through calculatePayment.
  const result = calculatePayment({
    cargoId: spec.cargoId,
    amount: 1,
    distanceTiles: spec.distanceTiles,
    tripTicks: tripTicksFor(spec),
    vehicle: { transport: spec.transport, unitTypes: unitTypesFor(spec) },
  });
  let capacity = 0;
  for (const type of unitTypesFor(spec)) {
    if (type.transport === 'train' && 'role' in type && type.role === 'loco') continue;
    if (Array.isArray(type.cargoClasses) && type.cargoClasses.includes(result.cargoClass)) {
      capacity += 'capacity' in type && typeof type.capacity === 'number' ? type.capacity : 0;
    }
  }
  return capacity;
}

function ledgerShape(ledger: RivalCompanyState['ledger']): Array<Omit<RivalCompanyState['ledger'][number], 'id'>> {
  return ledger.map(({ id: _id, ...entry }) => entry);
}

function money(value: number): string {
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(Math.round(value)).toLocaleString('en-US')}`;
}

describe('RIV-010 AI soak and fairness', () => {
  test('rivals pay the same purchase, running and delivery costs as the player for all four modes', () => {
    for (const spec of Object.values(MODE_SPECS)) {
      const company = createRivalCompany({
        id: 2,
        name: `Fair ${spec.key} rival`,
        startingCash: SETTINGS.startingMoney,
      });
      const player = makePlayerState();

      // 1. Purchase: same cost, same units, same ledger category and amount.
      const rivalBuy = buyRivalVehicle(
        company,
        {
          transport: spec.transport,
          typeId: spec.typeId,
          wagonTypeIds: wagonsFor(spec),
          tile: { x: 8, y: 8 },
        },
        { registry: ALL_TRANSPORT_REGISTRY },
      );
      expect(rivalBuy.ok).toBe(true);
      if (!rivalBuy.ok) return;
      const playerBuy = buyVehicle(
        player,
        {
          transport: spec.transport,
          typeId: spec.typeId,
          wagonTypeIds: wagonsFor(spec),
          depotId: depotIdFor(spec.transport),
        },
        {
          registry: ALL_TRANSPORT_REGISTRY,
          fleetDepots: spec.transport === 'truck' ? [] : NON_ROAD_DEPOTS,
        },
      );
      expect(playerBuy.ok).toBe(true);
      if (!playerBuy.ok) return;

      const expectedCost = purchaseCostFor(spec);
      expect(rivalBuy.cost).toBe(expectedCost);
      expect(playerBuy.cost).toBe(expectedCost);
      expect(rivalBuy.vehicle.units.map((unit) => unit.typeId)).toEqual(unitTypeIds(spec));
      expect(player.vehicles[0].units.map((unit) => unit.typeId)).toEqual(unitTypeIds(spec));
      expect(company.cash).toBe(SETTINGS.startingMoney - expectedCost);
      expect(player.money).toBe(SETTINGS.startingMoney - expectedCost);
      expect(rivalBuy.ledgerEntry?.category).toBe('vehicle_purchase');
      expect(rivalBuy.ledgerEntry?.amount).toBe(-expectedCost);
      const playerPurchase = recordLedgerEntry(player, {
        category: 'vehicle_purchase',
        amount: -(playerBuy.cost ?? 0),
        refId: playerBuy.vehicle!.id,
      });
      expect(rivalBuy.ledgerEntry).toEqual(playerPurchase);

      // 2. Daily running cost: same per-unit rule for the player and the rival.
      const expectedDaily = dailyCostFor(spec);
      const rivalDay = advanceRivalDay(company, { registry: ALL_TRANSPORT_REGISTRY });
      expect(rivalDay.ok).toBe(true);
      if (!rivalDay.ok) return;
      expect(rivalDay.totalCost).toBeCloseTo(expectedDaily, 10);
      player.day = 1;
      const playerRunning = recordRunningCost(player, {
        amount: expectedDaily,
        refId: player.vehicles[0].id,
      });
      expect(rivalDay.entries).toHaveLength(1);
      expect(rivalDay.entries[0]).toEqual(playerRunning);
      expect(company.cash).toBeCloseTo(player.money, 10);

      // 3. Delivery payment: shared CRG-010 engine, suitable vehicle, identical ledger entry.
      const tripTicks = tripTicksFor(spec);
      const expected = calculatePayment({
        cargoId: spec.cargoId,
        amount: spec.amount,
        distanceTiles: spec.distanceTiles,
        tripTicks,
        vehicle: { transport: spec.transport, unitTypes: unitTypesFor(spec) },
      });
      expect(expected.suitable).toBe(true);
      expect(expected.payment).toBeGreaterThan(dailyCostFor(spec) * spec.intervalDays);
      expect(spec.amount).toBeLessThanOrEqual(carryingCapacityFor(spec));

      const rivalDelivery = recordRivalDelivery(
        company,
        {
          vehicleId: rivalBuy.vehicle.id,
          cargoId: spec.cargoId,
          amount: spec.amount,
          distanceTiles: spec.distanceTiles,
          tripTicks,
        },
        { registry: ALL_TRANSPORT_REGISTRY },
      );
      expect(rivalDelivery.ok).toBe(true);
      if (!rivalDelivery.ok) return;
      expect(rivalDelivery.payment).toBe(expected.payment);
      expect(rivalDelivery.result).toEqual(expected);
      expect(rivalDelivery.ledgerEntry?.category).toBe('delivery');
      expect(rivalDelivery.ledgerEntry?.amount).toBe(expected.payment);
      const playerIncome = recordDeliveryIncome(player, {
        amount: expected.payment,
        refId: player.vehicles[0].id,
      });
      expect(rivalDelivery.ledgerEntry).toEqual(playerIncome);
      expect(company.cash).toBeCloseTo(player.money, 10);

      // Whole ledger parity: same entries in the same order for this mode.
      expect(rivalDelivery.ok && rivalDelivery.result.suitable).toBe(true);
      expect(company.ledger).toEqual(player.ledger);
      expect(ledgerTotals(company.ledger)).toEqual(ledgerTotals(player.ledger));
      expect(reconcileCash(company.ledger, SETTINGS.startingMoney, company.cash).balanced).toBe(true);
      expect(reconcileCash(player.ledger, SETTINGS.startingMoney, player.money).balanced).toBe(true);
      expect(validateLedger(company.ledger, company.nextId)).toEqual([]);
      expect(validateRivalCompany(company)).toEqual([]);
    }
  });

  test('20-year AI soak: rivals with trucks, trains, ships and planes profit without crashes, deadlocks or runaway money', () => {
    const YEARS = 20;
    const DAYS = YEARS * 365;

    // Setup: player truck (mirrors rival truck) and four rivals, one per transport mode.
    const player = makePlayerState();
    const truckSpec = MODE_SPECS.truck;
    const playerBuy = buyVehicle(
      player,
      {
        transport: 'truck',
        typeId: truckSpec.typeId,
        depotId: ROAD_DEPOT_ID,
      },
      { registry: ALL_TRANSPORT_REGISTRY },
    );
    expect(playerBuy.ok).toBe(true);
    if (!playerBuy.ok) return;
    recordLedgerEntry(player, {
      category: 'vehicle_purchase',
      amount: -(playerBuy.cost ?? 0),
      refId: playerBuy.vehicle!.id,
    });

    interface RivalConfig {
      id: number;
      name: string;
      spec: ModeSpec;
      tile: TileCoord;
    }
    const RIVALS: RivalConfig[] = [
      { id: 2, name: 'North Haulage', spec: MODE_SPECS.truck, tile: { x: 24, y: 26 } },
      { id: 3, name: 'Rail Runner', spec: MODE_SPECS.train, tile: { x: 90, y: 20 } },
      { id: 4, name: 'Tidewater Freight', spec: MODE_SPECS.boat, tile: { x: 90, y: 90 } },
      { id: 5, name: 'Skyline Air Cargo', spec: MODE_SPECS.plane, tile: { x: 20, y: 90 } },
    ];
    const rivals = new Map<number, RivalCompanyState>();
    const routeIds = new Map<number, number>();
    const vehicleIds = new Map<number, number>();

    for (const config of RIVALS) {
      const company = createRivalCompany({
        id: config.id,
        name: config.name,
        startingCash: SETTINGS.startingMoney,
      });
      const { spec } = config;
      let vehicleId: number;
      if (config.id === 2) {
        // Buy first so vehicle and unit IDs match the player; then add and assign the route.
        const bought = buyRivalVehicle(
          company,
          { transport: spec.transport, typeId: spec.typeId, wagonTypeIds: wagonsFor(spec) },
          { registry: ALL_TRANSPORT_REGISTRY },
        );
        expect(bought.ok).toBe(true);
        if (!bought.ok) return;
        vehicleId = bought.vehicle.id;
        const route = addRivalRoute(company, {
          name: `${config.name} Grain Line`,
          transport: 'truck',
          orders: [
            { stopId: config.id * 10 + 1, tile: { x: 4, y: 5 }, load: 'load', cargoId: spec.cargoId },
            { stopId: config.id * 10 + 2, tile: { x: 24, y: 8 }, load: 'noLoad' },
          ],
        });
        expect(route.ok).toBe(true);
        if (!route.ok) return;
        routeIds.set(config.id, route.route.id);
        const assigned = assignRivalVehicle(company, vehicleId, route.route.id);
        expect(assigned.ok).toBe(true);
      } else {
        const route = addRivalRoute(company, {
          name: `${config.name} ${spec.key} line`,
          transport: spec.transport,
          orders: [
            { stopId: config.id * 10 + 1, tile: { x: 4, y: 5 }, load: 'load', cargoId: spec.cargoId },
            { stopId: config.id * 10 + 2, tile: { x: 24, y: 8 }, load: 'noLoad' },
          ],
        });
        expect(route.ok).toBe(true);
        if (!route.ok) return;
        routeIds.set(config.id, route.route.id);
        const bought = buyRivalVehicle(
          company,
          {
            transport: spec.transport,
            typeId: spec.typeId,
            wagonTypeIds: wagonsFor(spec),
            routeId: route.route.id,
            tile: { x: 4, y: 5 },
          },
          { registry: ALL_TRANSPORT_REGISTRY },
        );
        expect(bought.ok).toBe(true);
        if (!bought.ok) return;
        vehicleId = bought.vehicle.id;
      }
      vehicleIds.set(config.id, vehicleId);
      expect(company.vehicles).toHaveLength(1);
      expect(company.vehicles[0]!.routeId).toBe(routeIds.get(config.id));
      expect(validateRivalCompany(company)).toEqual([]);
      rivals.set(config.id, company);
    }

    const expectedPayments = new Map<string, number>();
    for (const spec of Object.values(MODE_SPECS)) {
      const payment = expectedPaymentFor(spec);
      expect(payment).toBeGreaterThan(0);
      expect(payment).toBeGreaterThan(dailyCostFor(spec) * spec.intervalDays);
      expect(spec.amount).toBeLessThanOrEqual(carryingCapacityFor(spec));
      expectedPayments.set(spec.key, payment);
    }

    const marketCompanies: MarketCompany[] = [
      { id: 1, name: player.company.name, isPlayer: true },
      ...RIVALS.map((config) => ({ id: config.id, name: config.name, isPlayer: false })),
    ];
    let market: RivalMarketState = createRivalMarketState(marketCompanies, {
      mapSize: 128,
      day: 0,
    });

    interface CompanyStats {
      units: number;
      deliveries: number;
      contractsCompleted: number;
      cargoUnits: Map<string, number>;
    }
    const stats = new Map<number, CompanyStats>();
    for (const id of [1, 2, 3, 4, 5]) {
      stats.set(id, { units: 0, deliveries: 0, contractsCompleted: 0, cargoUnits: new Map() });
    }

    interface PendingAward {
      companyId: number;
      price: number;
      dueDay: number;
      baselineCargo: number;
      baselineUnits: number;
      baselineDeliveries: number;
    }
    const pending = new Map<string, PendingAward>();
    const completedContracts = new Set<string>();
    let contractRef = 1;

    const rivalById = new Map(RIVALS.map((config) => [config.id, config]));
    const yearly: Array<{
      year: number;
      cash: Record<number, number>;
      value: Record<number, number>;
      profit: Record<number, number>;
    }> = [];
    let previousNet = new Map<number, number>([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
    let minCash = new Map<number, number>([[1, player.money], [2, 0], [3, 0], [4, 0], [5, 0]]);
    for (const [id, company] of rivals) minCash.set(id, company.cash);

    let replacedAtYear10 = 0;

    const recordDeliveryStats = (companyId: number, cargoId: string, units: number): void => {
      const entry = stats.get(companyId)!;
      entry.units += units;
      entry.deliveries += 1;
      entry.cargoUnits.set(cargoId, (entry.cargoUnits.get(cargoId) ?? 0) + units);
    };

    const recordMarket = (companyId: number, cargoId: string, tile: TileCoord, units: number, day: number): void => {
      market = recordMarketDeliveryAtTile(market, { companyId, cargoId, tile, units, day });
    };

    for (let day = 1; day <= DAYS; day++) {
      player.day = day;

      // Every rival runs its day: same shared daily running cost rule as the player.
      for (const config of RIVALS) {
        const company = rivals.get(config.id)!;
        const dayResult = advanceRivalDay(company, { registry: ALL_TRANSPORT_REGISTRY });
        expect(dayResult.ok).toBe(true);
        if (!dayResult.ok) return;
        expect(dayResult.day).toBe(day);
        expect(dayResult.totalCost).toBeCloseTo(dailyCostFor(config.spec), 10);
        expect(company.vehicles).toHaveLength(1);
        expect(company.vehicles[0]!.routeId).toBe(routeIds.get(config.id));
        expect(company.vehicles[0]!.alert).toBeNull();
      }
      recordRunningCost(player, {
        amount: dailyCostFor(truckSpec),
        refId: player.vehicles[0]!.id,
      });

      // Player truck dispatches on the same schedule as the rival truck (grain in the NW region).
      if (day % truckSpec.intervalDays === 0) {
        const payment = expectedPayments.get(truckSpec.key)!;
        recordDeliveryIncome(player, { amount: payment, refId: player.vehicles[0]!.id });
        recordDeliveryStats(1, truckSpec.cargoId, truckSpec.amount);
        recordMarket(1, truckSpec.cargoId, { x: 20, y: 20 }, truckSpec.amount, day);
      }

      // Rival deliveries for all four modes.
      for (const config of RIVALS) {
        const { spec } = config;
        if (day % spec.intervalDays !== 0) continue;
        const company = rivals.get(config.id)!;
        const vehicle = company.vehicles[0]!;
        expect(vehicle.transport).toBe(spec.transport);
        expect(vehicle.alert).toBeNull();
        const delivery = recordRivalDelivery(
          company,
          {
            vehicleId: vehicle.id,
            cargoId: spec.cargoId,
            amount: spec.amount,
            distanceTiles: spec.distanceTiles,
            tripTicks: tripTicksFor(spec),
          },
          { registry: ALL_TRANSPORT_REGISTRY },
        );
        expect(delivery.ok).toBe(true);
        if (!delivery.ok) return;
        expect(delivery.payment).toBe(expectedPayments.get(spec.key)!);
        expect(delivery.result.suitable).toBe(true);
        expect(delivery.result.freshnessFactor).toBe(1);
        expect(delivery.ledgerEntry?.category).toBe('delivery');
        expect(delivery.ledgerEntry?.amount).toBe(delivery.payment);
        recordDeliveryStats(config.id, spec.cargoId, spec.amount);
        recordMarket(config.id, spec.cargoId, config.tile, spec.amount, day);
      }

      // Year 10 fleet renewal: worn rail, ship and plane vehicles are replaced on their routes.
      if (day === 10 * 365) {
        for (const config of RIVALS) {
          if (config.id === 2) continue; // Truck stays in the player-parity pair.
          const company = rivals.get(config.id)!;
          for (const unit of company.vehicles[0]!.units) unit.condition = 0.2;
          const oldVehicleId = company.vehicles[0]!.id;
          const report = replaceWornRivalVehicles(company, { registry: ALL_TRANSPORT_REGISTRY });
          expect(report.replaced).toBe(1);
          expect(report.actions).toHaveLength(1);
          expect(report.actions[0]!.kind).toBe('replace_vehicle');
          expect(report.actions[0]!.ok).toBe(true);
          expect(report.actions[0]!.vehicleId).toBe(oldVehicleId);
          expect(company.vehicles).toHaveLength(1);
          expect(company.vehicles[0]!.id).not.toBe(oldVehicleId);
          expect(company.vehicles[0]!.routeId).toBe(routeIds.get(config.id));
          expect(company.vehicles[0]!.units.every((unit) => unit.condition === 1)).toBe(true);
          expect(validateRivalCompany(company)).toEqual([]);
          replacedAtYear10 += 1;
        }
      }

      // Resolve contract awards that are due today.
      for (const [contractId, award] of [...pending.entries()]) {
        if (award.dueDay !== day) continue;
        const definition = getContractDefinition(contractId);
        const company = rivals.get(award.companyId)!;
        const config = rivalById.get(award.companyId)!;
        const entry = stats.get(award.companyId)!;
        let succeeded = false;
        if (definition.goal === 'cargo' && definition.cargo !== null) {
          const delivered = (entry.cargoUnits.get(definition.cargo) ?? 0) - award.baselineCargo;
          succeeded = delivered >= definition.amount;
        } else if (definition.goal === 'rail_units') {
          succeeded = config.spec.transport === 'train' && entry.units - award.baselineUnits >= definition.amount;
        } else if (definition.goal === 'sea_deliveries') {
          succeeded =
            config.spec.transport === 'boat' && entry.deliveries - award.baselineDeliveries >= definition.amount;
        }
        const resolved = resolveContractAward(market, contractId, succeeded ? 'completed' : 'failed', day);
        market = resolved.state;
        pending.delete(contractId);
        if (succeeded) {
          completedContracts.add(contractId);
          entry.contractsCompleted += 1;
          // Shared ledger rules: contract reward income and cash move together.
          company.cash += award.price;
          recordLedgerEntry(company as unknown as GameState, {
            category: 'contract_reward',
            amount: award.price,
            refId: contractRef++,
          });
        }
      }

      // Every 60 days, open contracts that are neither completed nor active.
      if (day >= 30 && (day - 30) % 60 === 0) {
        const cycle = Math.floor((day - 30) / 60);
        for (let index = 0; index < CONTRACT_DEFINITIONS.length; index++) {
          const definition = CONTRACT_DEFINITIONS[index]!;
          if (completedContracts.has(definition.id) || pending.has(definition.id)) continue;
          const bidders = RIVALS.filter((config) => {
            if (config.spec.transport === 'truck') return false; // Keep the player-parity pair free of rewards.
            if (definition.goal === 'rail_units') return config.spec.transport === 'train';
            if (definition.goal === 'sea_deliveries') return config.spec.transport === 'boat';
            // The starter contract opens to every rival; other cargo contracts only to carriers of that cargo.
            if (definition.id === 'starter_contract') return true;
            return config.spec.cargoId === definition.cargo;
          });
          if (bidders.length === 0) continue;
          const bidDay = day;
          const bids = bidders.map((config) => ({
            companyId: config.id,
            price: Math.max(0, definition.reward - 50 - ((cycle + index + config.id) % 3) * 50),
            deliveryDays: definition.deadlineDays,
          }));
          const result = competeForContract(market, definition.id, bids, bidDay);
          market = result.state;
          const winnerEntry = stats.get(result.winner.companyId)!;
          pending.set(definition.id, {
            companyId: result.winner.companyId,
            price: result.winner.price,
            dueDay: bidDay + result.winner.deliveryDays,
            baselineCargo: definition.cargo ? winnerEntry.cargoUnits.get(definition.cargo) ?? 0 : 0,
            baselineUnits: winnerEntry.units,
            baselineDeliveries: winnerEntry.deliveries,
          });
        }
      }

      // Year-end checks: finite books, positive profit, bounded money and valid state.
      if (day % 365 === 0) {
        const year = day / 365;
        const cash: Record<number, number> = {};
        const value: Record<number, number> = {};
        const profit: Record<number, number> = {};
        for (const id of [1, 2, 3, 4, 5]) {
          const ledger = id === 1 ? player.ledger : rivals.get(id)!.ledger;
          const currentCash = id === 1 ? player.money : rivals.get(id)!.cash;
          const vehicles = id === 1 ? player.vehicles : rivals.get(id)!.vehicles;
          const debt = id === 1 ? player.company.debt : rivals.get(id)!.debt;
          const totals = ledgerTotals(ledger);
          const breakdown = companyValueBreakdown({
            cash: currentCash,
            vehicles,
            debt,
            registry: ALL_TRANSPORT_REGISTRY,
          });
          const yearProfit = totals.net - previousNet.get(id)!;
          cash[id] = currentCash;
          value[id] = breakdown.total;
          profit[id] = yearProfit;
          previousNet.set(id, totals.net);
          minCash.set(id, Math.min(minCash.get(id) ?? currentCash, currentCash));

          expect(Number.isFinite(currentCash)).toBe(true);
          expect(Number.isFinite(breakdown.total)).toBe(true);
          expect(Number.isFinite(yearProfit)).toBe(true);
          expect(yearProfit).toBeGreaterThan(0); // All companies profit every year, including after fleet renewal.
          expect(yearProfit).toBeLessThan(1_000_000); // No runaway yearly income.
          expect(currentCash).toBeGreaterThan(0);
          expect(breakdown.total).toBeLessThan(10_000_000); // No runaway company value over 20 years.
          expect(reconcileCash(ledger, SETTINGS.startingMoney, currentCash).balanced).toBe(true);
        }
        yearly.push({ year, cash, value, profit });
        if (year % 5 === 0) {
          for (const id of [2, 3, 4, 5]) {
            const company = rivals.get(id)!;
            expect(validateRivalCompany(company)).toEqual([]);
            expect(validateLedger(company.ledger, company.nextId)).toEqual([]);
            expect(reconcileCash(company.ledger, SETTINGS.startingMoney, company.cash).balanced).toBe(true);
          }
          expect(validateLedger(player.ledger, player.nextId)).toEqual([]);
          expect(reconcileCash(player.ledger, SETTINGS.startingMoney, player.money).balanced).toBe(true);
        }
      }
    }

    expect(replacedAtYear10).toBe(3); // Train, ship and plane were replaced at year 10.

    // The 20-year run completed every scheduled day and delivery with no deadlock.
    expect(player.day).toBe(DAYS);
    expect(stats.get(1)!.deliveries).toBe(DAYS / truckSpec.intervalDays);
    expect(stats.get(2)!.deliveries).toBe(DAYS / MODE_SPECS.truck.intervalDays);
    expect(stats.get(3)!.deliveries).toBe(Math.floor(DAYS / MODE_SPECS.train.intervalDays));
    expect(stats.get(4)!.deliveries).toBe(DAYS / MODE_SPECS.boat.intervalDays);
    expect(stats.get(5)!.deliveries).toBe(Math.floor(DAYS / MODE_SPECS.plane.intervalDays));
    for (const config of RIVALS) {
      const company = rivals.get(config.id)!;
      expect(validateRivalCompany(company)).toEqual([]);
      expect(company.day).toBe(DAYS);
      expect(company.vehicles).toHaveLength(1);
      expect(company.vehicles[0]!.routeId).toBe(routeIds.get(config.id));
      expect(ledgerTotals(company.ledger).net).toBeGreaterThan(0);
    }

    // Fairness over the full soak: the rival truck has the same cash, totals and ledger flow as the player.
    const rivalTruck = rivals.get(2)!;
    expect(rivalTruck.cash).toBe(player.money);
    expect(rivalTruck.day).toBe(player.day);
    expect(ledgerTotals(rivalTruck.ledger)).toEqual(ledgerTotals(player.ledger));
    expect(ledgerShape(rivalTruck.ledger)).toEqual(ledgerShape(player.ledger));
    expect(rivalTruck.ledger.filter((entry) => entry.category === 'delivery').length).toBe(
      player.ledger.filter((entry) => entry.category === 'delivery').length,
    );
    expect(rivalTruck.ledger.filter((entry) => entry.category === 'running_cost').length).toBe(
      player.ledger.filter((entry) => entry.category === 'running_cost').length,
    );
    expect(minCash.get(1)!).toBeGreaterThan(0);

    // Contract competition: failed bids retried, goals completed and paid once.
    expect(completedContracts.has('rail_haul')).toBe(true);
    expect(completedContracts.has('sea_delivery')).toBe(true);
    expect(completedContracts.has('starter_contract')).toBe(true);
    const completedAwards = market.awards.filter((award) => award.status === 'completed');
    const failedAwards = market.awards.filter((award) => award.status === 'failed');
    expect(completedAwards.map((award) => award.contractId).sort()).toEqual([
      'rail_haul',
      'sea_delivery',
      'starter_contract',
    ]);
    expect(failedAwards.map((award) => award.contractId)).toEqual(['starter_contract', 'starter_contract']);
    const starterAwards = market.awards.filter((award) => award.contractId === 'starter_contract');
    expect(starterAwards.map((award) => award.status)).toEqual(['failed', 'failed', 'completed']);
    expect(market.awards.filter((award) => award.status === 'active')).toHaveLength(0);
    // No rival bids on cargo contracts it can never carry.
    expect(market.awards.filter((award) => award.contractId === 'fuel_run')).toHaveLength(0);
    expect(market.awards.filter((award) => award.contractId === 'chem_run')).toHaveLength(0);
    for (const award of completedAwards) {
      const definition = getContractDefinition(award.contractId);
      expect(award.price).toBeGreaterThanOrEqual(0);
      expect(award.price).toBeLessThanOrEqual(definition.reward);
      expect(stats.get(award.companyId)!.contractsCompleted).toBeGreaterThanOrEqual(1);
    }
    // Completed contracts are paid through the shared contract_reward ledger category.
    const contractEntries = [...rivals.values()].flatMap((company) =>
      company.ledger.filter((entry) => entry.category === 'contract_reward'),
    );
    expect(contractEntries).toHaveLength(completedAwards.length);
    expect(contractEntries.reduce((sum, entry) => sum + entry.amount, 0)).toBe(
      completedAwards.reduce((sum, award) => sum + award.price, 0),
    );
    expect(reconcileCash(rivalTruck.ledger, SETTINGS.startingMoney, rivalTruck.cash).balanced).toBe(true);

    // Market share report: same cargo in the same region gives the player and rival truck an even split.
    const view = marketShareView(market);
    expect(view.day).toBe(DAYS);
    const cells = new Map(view.cells.map((cell) => [`${cell.cargoId}/${cell.regionId}`, cell]));
    expect([...cells.keys()].sort()).toEqual(['goods/se', 'grain/ne', 'grain/nw', 'mail/sw']);
    const grainNw = cells.get('grain/nw')!;
    expect(grainNw.rows.map((row) => [row.companyId, row.units, row.sharePercent])).toEqual([
      [1, stats.get(1)!.units, 50],
      [2, stats.get(2)!.units, 50],
    ]);
    expect(grainNw.rows[0]!.units).toBe(grainNw.rows[1]!.units);
    expect(grainNw.leaderCompanyId).toBe(1);
    expect(cells.get('grain/ne')!.rows.map((row) => [row.companyId, row.sharePercent])).toEqual([[3, 100]]);
    expect(cells.get('goods/se')!.rows.map((row) => [row.companyId, row.sharePercent])).toEqual([[4, 100]]);
    expect(cells.get('mail/sw')!.rows.map((row) => [row.companyId, row.sharePercent])).toEqual([[5, 100]]);
    for (const cell of view.cells) {
      const totalShare = cell.rows.reduce((sum, row) => sum + row.share, 0);
      expect(totalShare).toBeCloseTo(1, 10);
      expect(cell.totalUnits).toBe(cell.rows.reduce((sum, row) => sum + row.units, 0));
    }
    for (const id of [1, 2, 3, 4, 5]) {
      expect(view.rows.some((row) => row.companyId === id)).toBe(true);
    }

    // Company values and the RIV-005 leaderboard for the report.
    const leaderboardInputs: LeaderboardCompanyInput[] = [1, 2, 3, 4, 5].map((id) => {
      const isPlayer = id === 1;
      const ledger = isPlayer ? player.ledger : rivals.get(id)!.ledger;
      const currentCash = isPlayer ? player.money : rivals.get(id)!.cash;
      const vehicles = isPlayer ? player.vehicles : rivals.get(id)!.vehicles;
      const debt = isPlayer ? player.company.debt : rivals.get(id)!.debt;
      const breakdown = companyValueBreakdown({
        cash: currentCash,
        vehicles,
        debt,
        registry: ALL_TRANSPORT_REGISTRY,
      });
      const entry = stats.get(id)!;
      return {
        id,
        name: isPlayer ? player.company.name : rivals.get(id)!.name,
        isPlayer,
        value: breakdown.total,
        profit: ledgerTotals(ledger).net,
        cargoDelivered: entry.units,
        contractsCompleted: entry.contractsCompleted,
      };
    });
    const valueBoard = rankLeaderboard(leaderboardInputs, 'value');
    expect(valueBoard.entries).toHaveLength(5);
    for (const entry of valueBoard.entries) {
      expect(Number.isFinite(entry.value)).toBe(true);
      expect(entry.value).toBeGreaterThan(0);
      expect(entry.value).toBeLessThan(10_000_000);
    }
    const playerEntry = valueBoard.entries.find((entry) => entry.companyId === 1)!;
    const truckEntry = valueBoard.entries.find((entry) => entry.companyId === 2)!;
    expect(playerEntry.value).toBe(truckEntry.value); // Same costs, same income, same value.
    expect(playerEntry.rank).toBe(truckEntry.rank);
    expect(playerEntry.tied).toBe(true);
    expect(truckEntry.tied).toBe(true);
    const profitBoard = rankLeaderboard(leaderboardInputs, 'profit');
    expect(profitBoard.entries.find((entry) => entry.companyId === 1)!.rank).toBe(
      profitBoard.entries.find((entry) => entry.companyId === 2)!.rank,
    );

    // Build and print the test report: company values, profit, cargo and market share.
    const lines: string[] = [];
    lines.push(`[RIV-010] 20-year AI soak report — day ${DAYS} (${YEARS} years), ${completedAwards.length} completed contracts, ${failedAwards.length} failed and ${market.awards.filter((award) => award.status === 'active').length} active`);
    lines.push('Company values (ECO-003) and net profit:');
    for (const input of leaderboardInputs) {
      const entry = stats.get(input.id)!;
      const config = input.id === 1 ? null : rivalById.get(input.id)!;
      const mode = input.id === 1 ? 'truck' : config!.spec.key;
      lines.push(
        `  ${input.name} (${input.isPlayer ? 'player' : 'rival'}, ${mode}): value ${money(input.value ?? 0)}, profit ${money(input.profit)}, cargo ${entry.units} units, contracts ${entry.contractsCompleted}`,
      );
    }
    lines.push('Market share by cargo and region:');
    for (const cell of view.cells) {
      lines.push(
        `  ${cell.cargoId}/${cell.regionId}: ${cell.rows
          .map((row) => `${row.companyName} ${row.sharePercent.toFixed(2)}% (${row.units} units)`)
          .join(', ')}`,
      );
    }
    lines.push(
      `Contract awards: ${completedAwards.map((award) => `${award.contractId}->${rivals.get(award.companyId)!.name}@${money(award.price)}`).join(', ')}`,
    );
    lines.push(
      `Year-20 values: ${valueBoard.entries.map((entry) => `#${entry.rank} ${entry.companyName} ${money(entry.value)}`).join(' | ')}`,
    );
    const report = lines.join('\n');
    console.log(`\n${report}`);

    expect(report).toContain('Company values (ECO-003) and net profit:');
    expect(report).toContain('Market share by cargo and region:');
    for (const input of leaderboardInputs) {
      expect(report).toContain(input.name);
      expect(report).toContain(`value ${money(input.value ?? 0)}`);
    }
    expect(report).toContain('Tycoon Transport 50.00%');
    expect(report).toContain('North Haulage 50.00%');
    expect(report).toContain('Tidewater Freight 100.00%');
    expect(report).toContain('Skyline Air Cargo 100.00%');
    expect(report).toContain('Rail Runner 100.00%');

    // A yearly timeline exists for all 20 years and nothing ran away.
    expect(yearly).toHaveLength(YEARS);
    expect(yearly[0]!.year).toBe(1);
    expect(yearly[YEARS - 1]!.year).toBe(YEARS);
    for (const row of yearly) {
      for (const id of [2, 3, 4, 5]) {
        expect(row.profit[id]).toBeGreaterThan(0);
        expect(row.value[id]).toBeLessThan(10_000_000);
      }
    }
    const totalFinalCash = [1, 2, 3, 4, 5].reduce(
      (sum, id) => sum + (id === 1 ? player.money : rivals.get(id)!.cash),
      0,
    );
    expect(totalFinalCash).toBeLessThan(20_000_000);
    // The two 60-day fixed schedules per year keep yearly profit steady, not exponential.
    for (const id of [2, 3, 4, 5]) {
      const firstYear = yearly[0]!.profit[id]!;
      const lastYear = yearly[YEARS - 1]!.profit[id]!;
      expect(lastYear).toBeLessThan(firstYear * 2 + 25_000);
      expect(lastYear).toBeGreaterThan(firstYear * 0.5 - 25_000);
    }
  });

  test('rivals pay the same infrastructure build costs and debt interest as the player', () => {
    // --- Part 1: infrastructure. Rival truck stops cost the shared player price, are
    // charged through the rival ledger and become real world stops.
    const world = makeRivalBuildWorld();
    const playerBefore = { money: world.money, buildSpend: world.buildSpend };
    const startingCash = 50_000;
    const rival = createRivalCompany({ id: 2, name: 'Fair Builder', startingCash });
    const report = growRivalFleet(world, rival, { modes: ['truck'] });
    expect(report.routesAdded).toBe(1);
    expect(report.stopsBuilt).toBe(2);
    expect(report.infrastructureSpent).toBe(COSTS.stationBuild * 2);
    // The player cash and buildSpend are not charged for rival infrastructure.
    expect(world.money).toBe(playerBefore.money);
    expect(world.buildSpend).toBe(playerBefore.buildSpend);
    expect(world.stations).toHaveLength(2);
    const route = rival.routes[0]!;

    // The shared player ledger helper maps kind 'station' to category station_build with
    // a negative amount equal to the shared COSTS.stationBuild price.
    const player = makePlayerState();
    const playerEntry = recordBuildExpense(player, {
      kind: 'station',
      amount: COSTS.stationBuild,
      refId: 9,
    });
    expect(playerEntry.category).toBe('station_build');
    expect(playerEntry.amount).toBe(-COSTS.stationBuild);
    const stationEntries = rival.ledger.filter((entry) => entry.category === 'station_build');
    expect(stationEntries).toHaveLength(2);
    for (const entry of stationEntries) {
      expect(entry.category).toBe(playerEntry.category);
      expect(entry.amount).toBe(playerEntry.amount);
      const order = route.orders.find((item) => item.stopId === entry.refId);
      expect(order).toBeDefined();
      const station = world.stations.find((stop) => stop.id === entry.refId);
      expect(station).toBeDefined();
      expect(station!.tile).toEqual(order!.tile);
      expect(station!.waiting).toBe(0);
    }
    const purchaseCost =
      report.actions.find((action) => action.kind === 'buy_vehicle' && action.ok)?.cost ?? 0;
    expect(rival.cash).toBe(startingCash - COSTS.stationBuild * 2 - purchaseCost);
    expect(reconcileCash(rival.ledger, startingCash, rival.cash).balanced).toBe(true);
    expect(validateLedger(rival.ledger, rival.nextId)).toEqual([]);
    expect(validateRivalCompany(rival)).toEqual([]);

    // --- Part 2: debt interest. A rival with debt pays the same daily interest as a
    // player loan of the same balance, recorded as loan_interest, and stops after repayment.
    const playerState = makePlayerState();
    playerState.day = 0;
    const borrowed = borrowLoan(playerState, { amount: 4_000 });
    expect(borrowed.ok).toBe(true);
    playerState.day = 1;
    const playerInterest = accrueDailyInterest(playerState);
    expect(playerInterest.totalInterest).toBeGreaterThan(0);
    const playerInterestEntry = playerInterest.entries[0]!;
    expect(playerInterestEntry.category).toBe('loan_interest');

    const debtor = createRivalCompany({
      id: 2,
      name: 'Fair Debtor',
      startingCash: 50_000,
      startingDebt: 4_000,
    });
    const day = advanceRivalDay(debtor, { registry: ALL_TRANSPORT_REGISTRY });
    expect(day.ok).toBe(true);
    if (!day.ok) return;
    expect(day.interestCost).toBe(playerInterest.totalInterest);
    expect(day.entries).toHaveLength(1);
    const rivalInterest = day.entries[0]!;
    expect(rivalInterest.category).toBe('loan_interest');
    expect(rivalInterest.amount).toBe(playerInterestEntry.amount);
    expect(rivalInterest.day).toBe(playerInterestEntry.day);
    expect(rivalInterest.note).toBe(playerInterestEntry.note);
    // Rival debt is one aggregate balance, so the entry references the company id.
    expect(rivalInterest.refId).toBe(debtor.id);
    expect(debtor.debt).toBe(4_000);
    expect(debtor.cash).toBe(50_000 - playerInterest.totalInterest);
    expect(reconcileCash(debtor.ledger, 50_000, debtor.cash).balanced).toBe(true);
    expect(validateRivalCompany(debtor)).toEqual([]);

    // No debt, no interest charge; debt repaid, interest stops.
    const debtFree = createRivalCompany({ id: 3, name: 'No Debt', startingCash: 1_000 });
    const freeDay = advanceRivalDay(debtFree);
    expect(freeDay.ok).toBe(true);
    if (!freeDay.ok) return;
    expect(freeDay.interestCost).toBe(0);
    expect(freeDay.entries).toHaveLength(0);

    const repaid = repayRivalLoan(debtor, { amount: 4_000 });
    expect(repaid.ok).toBe(true);
    const afterRepay = advanceRivalDay(debtor, { registry: ALL_TRANSPORT_REGISTRY });
    expect(afterRepay.ok).toBe(true);
    if (!afterRepay.ok) return;
    expect(afterRepay.interestCost).toBe(0);
    expect(afterRepay.entries.some((entry) => entry.category === 'loan_interest')).toBe(false);
  });
});
