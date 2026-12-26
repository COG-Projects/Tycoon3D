import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../src/data/industries';
import { SETTINGS } from '../../src/data/settings';
import {
  PROGRESS_PER_BATCH,
  productionRecipesFor,
  progressPerTick,
  type RecipeDef,
} from '../../src/sim/cargo/recipes';
import { runtimeRoom } from '../../src/sim/cargo/runtime';
import { cycleCargoPayment, cycleDemand, economicCycle } from '../../src/sim/economy/cycles';
import { unitCanCarryCargo } from '../../src/sim/fleet/classRules';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import { addVehicle } from '../../src/sim/fleet/state';
import type { TransportKind, VehicleState } from '../../src/sim/fleet/types';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { LedgerEntry, StationState, TileCoord } from '../../src/sim/types';

const SEED = 31337;
// Days well inside each cycle phase: normal (no multiplier), boom (1.15 price / 1.25 demand)
// and downturn (0.9 price / 0.75 demand).
const NORMAL_DAY = 180;
const BOOM_DAY = 90;
const DOWNTURN_DAY = 270;

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeRect(sim: Simulation, width: number, height: number): TileCoord {
  const size = sim.size;
  for (let y = 2; y <= size - height - 2; y++) {
    for (let x = 2; x <= size - width - 2; x++) {
      let ok = true;
      for (let dy = 0; dy < height && ok; dy++) {
        for (let dx = 0; dx < width; dx++) {
          if (!isFreeLand(sim, x + dx, y + dy)) {
            ok = false;
            break;
          }
        }
      }
      if (ok) return { x, y };
    }
  }
  throw new Error(`No free ${width}x${height} rectangle found`);
}

function flattenRect(sim: Simulation, origin: TileCoord, width: number, height: number, value = 2): void {
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      sim.state.heights[sim.index(origin.x + dx, origin.y + dy)] = value;
    }
  }
}

interface OrderInput {
  stopId: number;
  tile: TileCoord;
  load: RouteOrder['load'];
}

function addRoute(sim: Simulation, name: string, transport: TransportKind, inputs: OrderInput[]): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = inputs.map((input) => ({
    id: sim.state.nextId++,
    stopId: input.stopId,
    tile: { x: input.tile.x, y: input.tile.y },
    load: input.load,
    status: 'active',
    ghostTicks: 0,
    waitTicks: 0,
    cargoId: null,
  }));
  const route: Route = { id, name, transport, orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function addFleetVehicle(
  sim: Simulation,
  input: { name: string; transport: TransportKind; typeId: string; tile: TileCoord; routeId: number },
): VehicleState {
  return addVehicle(
    sim.fleet,
    {
      name: input.name,
      transport: input.transport,
      typeId: input.typeId,
      tile: { x: input.tile.x, y: input.tile.y },
      routeId: input.routeId,
      currentOrder: -1,
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

function smallTruckFits(cargoId: string): boolean {
  const truck = LIVE_VEHICLE_REGISTRY.byId.get('small_truck');
  return !!truck && unitCanCarryCargo(truck, cargoId);
}

function findBuyerFor(sim: Simulation, cargoId: string) {
  return (
    sim.state.industries.find((industry) => runtimeRoom(sim.state, industry.typeId, cargoId) > 0) ??
    null
  );
}

interface DeliveryRun {
  startDay: number;
  deliveryDay: number;
  paid: number;
  incomeTotal: number;
  trips: number;
  deliveryRows: LedgerEntry[];
  allDeliveryRows: LedgerEntry[];
}

// One real live-fleet delivery on a fixed game day: same seed, producer, buyer, stops, straight
// road and truck every time, so the base payment is the same and only the day changes.
function deliverOnDay(day: number): DeliveryRun {
  const sim = Simulation.newGame(SEED);
  sim.state.money = 500_000;
  const producer = sim.state.industries.find((ind) => {
    const type = getIndustryType(ind.typeId);
    return (
      type.kind === 'producer' &&
      !!type.outputCargoId &&
      smallTruckFits(type.outputCargoId) &&
      findBuyerFor(sim, type.outputCargoId) !== null
    );
  });
  if (!producer) throw new Error('No producer industry found');
  const cargoId = getIndustryType(producer.typeId).outputCargoId;
  if (!cargoId) throw new Error('Producer has no output cargo');
  const buyer = findBuyerFor(sim, cargoId);
  if (!buyer) throw new Error('No buyer industry found');
  const base = findFreeRect(sim, 10, 6);
  flattenRect(sim, base, 10, 6, 2);
  const bx = base.x;
  const by = base.y;
  expect(sim.buildStation(bx + 1, by + 2, 0).ok).toBe(true);
  expect(sim.buildStation(bx + 6, by + 2, 0).ok).toBe(true);
  const source = sim.stationAt(bx + 1, by + 2) as StationState | null;
  const sink = sim.stationAt(bx + 6, by + 2) as StationState | null;
  if (!source || !sink) throw new Error('Stations were not built');
  source.industryId = producer.id;
  sink.industryId = buyer.id;
  for (let x = bx + 1; x <= bx + 6; x++) expect(sim.buildRoad(x, by + 1).ok).toBe(true);

  // Pin the game day and the tick within that day before the run starts.
  sim.state.day = day;
  sim.state.tickInDay = 0;
  const route = addRoute(sim, 'Cycle pay line', 'truck', [
    { stopId: source.id, tile: source.tile, load: 'load' },
    { stopId: sink.id, tile: sink.tile, load: 'noLoad' },
  ]);
  const truck = addFleetVehicle(sim, {
    name: 'Cycle Truck',
    transport: 'truck',
    typeId: 'small_truck',
    tile: { x: bx + 1, y: by + 1 },
    routeId: route.id,
  });
  truck.currentOrder = 0;
  let paid = 0;
  let deliveryDay = day;
  for (let i = 0; i < 1200 && paid <= 0; i++) {
    sim.tick();
    if (truck.incomeTotal > 0) {
      paid = truck.incomeTotal;
      deliveryDay = sim.state.day;
    }
  }
  const allDeliveryRows = sim.state.ledger.filter((entry) => entry.category === 'delivery');
  const deliveryRows = allDeliveryRows.filter((entry) => entry.refId === truck.id);
  return {
    startDay: day,
    deliveryDay,
    paid,
    incomeTotal: truck.incomeTotal,
    trips: truck.trips,
    deliveryRows,
    allDeliveryRows,
  };
}

interface ProducerPick {
  typeId: string;
  recipe: RecipeDef;
  cargoId: string;
  amountPerBatch: number;
}

function pickProducer(sim: Simulation): ProducerPick {
  const recipes = sim.state.recipes ?? {};
  for (const typeId of Object.keys(recipes).sort()) {
    const type = getIndustryType(typeId);
    if (type.kind !== 'producer') continue;
    for (const recipe of productionRecipesFor(typeId)) {
      if (recipe.inputs.length > 0 || recipe.outputs.length !== 1) continue;
      if (recipe.byproducts.length > 0) continue;
      return {
        typeId,
        recipe,
        cargoId: recipe.outputs[0]!.cargoId,
        amountPerBatch: recipe.outputs[0]!.amount,
      };
    }
  }
  throw new Error('No producer recipe without inputs found');
}

describe('ECO-019 economic cycle in live payments and production', () => {
  test('live delivery payment uses cycleCargoPayment for the current day', () => {
    expect(economicCycle(NORMAL_DAY).phase).toBe('normal');
    expect(economicCycle(NORMAL_DAY).priceMultiplier).toBe(1);
    expect(economicCycle(BOOM_DAY).phase).toBe('boom');
    expect(economicCycle(BOOM_DAY).priceMultiplier).toBe(1.15);
    expect(economicCycle(DOWNTURN_DAY).phase).toBe('downturn');
    expect(economicCycle(DOWNTURN_DAY).priceMultiplier).toBe(0.9);

    const normal = deliverOnDay(NORMAL_DAY);
    const boom = deliverOnDay(BOOM_DAY);
    const downturn = deliverOnDay(DOWNTURN_DAY);

    // Each run books one real live-fleet delivery in its own cycle phase.
    for (const run of [normal, boom, downturn]) {
      expect(economicCycle(run.deliveryDay).phase).toBe(economicCycle(run.startDay).phase);
      expect(run.paid).toBeGreaterThan(0);
      expect(run.paid).toBe(run.incomeTotal);
      expect(run.trips).toBe(1);
      expect(run.deliveryRows).toHaveLength(1);
      expect(run.deliveryRows[0]!.amount).toBe(run.paid);
      expect(run.allDeliveryRows).toHaveLength(1);
    }

    // The same base payment is scaled by the day's cycle price multiplier: boom pays more,
    // downturn pays less, and the normal day pays the base amount.
    expect(normal.paid).toBe(cycleCargoPayment(normal.paid, normal.deliveryDay));
    expect(boom.paid).toBe(cycleCargoPayment(normal.paid, boom.deliveryDay));
    expect(downturn.paid).toBe(cycleCargoPayment(normal.paid, downturn.deliveryDay));
    expect(boom.paid).toBeGreaterThan(normal.paid);
    expect(downturn.paid).toBeLessThan(normal.paid);
    expect(boom.paid / normal.paid).toBeCloseTo(1.15, 2);
    expect(downturn.paid / normal.paid).toBeCloseTo(0.9, 2);
  });

  test('a boom phase does not create a free-money loop', () => {
    const normal = deliverOnDay(NORMAL_DAY);
    const boom = deliverOnDay(BOOM_DAY);
    const base = normal.paid;
    expect(base).toBeGreaterThan(0);

    // One boom delivery pays at most the boom multiplier on the normal base, once: the
    // multiplier is not applied twice and no extra income row is minted for the delivery.
    expect(boom.paid).toBeLessThanOrEqual(Math.round(base * 1.15 * 100) / 100);
    expect(boom.paid).toBeGreaterThan(base);
    expect(boom.incomeTotal).toBe(boom.paid);
    expect(boom.deliveryRows).toHaveLength(1);
    expect(boom.deliveryRows[0]!.amount).toBe(boom.paid);
    expect(boom.trips).toBe(1);

    // Prices stay inside the cycle band on every day of a full year and the year average is
    // the base price: repeated deliveries earn linearly per trip and do not compound.
    const yearBase = 1_000;
    let yearTotal = 0;
    for (let day = 0; day < 365; day++) {
      const pay = cycleCargoPayment(yearBase, day);
      expect(pay).toBeLessThanOrEqual(1.15 * yearBase);
      expect(pay).toBeGreaterThanOrEqual(0.9 * yearBase);
      expect(pay).toBeGreaterThan(0);
      yearTotal += pay;
    }
    const average = yearTotal / 365;
    expect(average).toBeGreaterThan(0.98 * yearBase);
    expect(average).toBeLessThan(1.02 * yearBase);
    // A boom day pays the 1.15 price multiplier once on the base (not compounded) and a
    // downturn day pays 0.9 of it.
    expect(cycleCargoPayment(yearBase, BOOM_DAY)).toBe(1_150);
    expect(cycleCargoPayment(yearBase, DOWNTURN_DAY)).toBe(900);
  });

  test('live industry output uses cycleDemand for the current day', () => {
    const probe = Simulation.newGame(SEED);
    const pick = pickProducer(probe);
    const perTick = progressPerTick(pick.recipe);
    expect(perTick).toBeGreaterThan(0);
    expect(perTick).toBeLessThan(PROGRESS_PER_BATCH);

    // One live tick advances the recipe by cycleDemand of the base rate for the current day.
    const phases: Array<[number, number]> = [
      [NORMAL_DAY, 1],
      [BOOM_DAY, 1.25],
      [DOWNTURN_DAY, 0.75],
    ];
    for (const [day, multiplier] of phases) {
      const sim = Simulation.newGame(SEED);
      const runtime = sim.state.recipes![pick.typeId]!;
      sim.state.day = day;
      sim.state.tickInDay = 0;
      const before = runtime.progress[pick.recipe.id] ?? 0;
      sim.tick();
      const after = runtime.progress[pick.recipe.id] ?? 0;
      expect(after - before).toBe(cycleDemand(perTick, day));
      expect(after - before).toBe(Math.round(perTick * multiplier));
    }

    // Four live days in a boom make more output than four days in a normal phase, and four
    // days in a downturn make less. Each phase stays inside one cycle phase over the run.
    const ticks = 4 * SETTINGS.ticksPerDay;
    const runDays = (day: number): { output: number; expected: number } => {
      for (let d = 0; d < 5; d++) {
        expect(economicCycle(day + d).phase).toBe(economicCycle(day).phase);
      }
      const sim = Simulation.newGame(SEED);
      const runtime = sim.state.recipes![pick.typeId]!;
      sim.state.day = day;
      sim.state.tickInDay = 0;
      const before = runtime.stock[pick.cargoId] ?? 0;
      for (let i = 0; i < ticks; i++) sim.tick();
      const after = runtime.stock[pick.cargoId] ?? 0;
      const batches = Math.floor((ticks * cycleDemand(perTick, day)) / PROGRESS_PER_BATCH);
      return { output: after - before, expected: batches * pick.amountPerBatch };
    };
    const normal = runDays(NORMAL_DAY);
    const boom = runDays(BOOM_DAY);
    const downturn = runDays(DOWNTURN_DAY);
    expect(normal.output).toBe(normal.expected);
    expect(boom.output).toBe(boom.expected);
    expect(downturn.output).toBe(downturn.expected);
    expect(boom.output).toBeGreaterThan(normal.output);
    expect(normal.output).toBeGreaterThan(downturn.output);
    expect(downturn.output).toBeGreaterThan(0);
  });
});
