import { describe, expect, test } from 'bun:test';
import { SETTINGS } from '../../src/data/settings';
import { loadGame, saveGame, validateGameState } from '../../src/save';
import {
  DEFAULT_AWARDS,
  applyGameAwards,
  awardCompanyStats,
  awardNewsLines,
  createAwardState,
  getGameAwardState,
  type AwardDefinition,
} from '../../src/sim/economy/awards';
import { recordDeliveryIncome } from '../../src/sim/economy/ledger';
import {
  LEAGUE_TITLES,
  RATING_DAYS_PER_QUARTER,
  RATING_PARTS,
  RATING_RULES,
  calculatePerformanceRating,
  collectRatingStats,
  createRatingState,
  currentPerformanceRating,
  getGameRatingState,
  leagueTitleFor,
  monthForDay,
  normalizeRatingState,
  recomputeMonthlyRating,
  type MonthlyRatingRecord,
  type RatingStats,
} from '../../src/sim/economy/rating';
import { addVehicle } from '../../src/sim/fleet/state';
import { Simulation } from '../../src/sim/simulation';
import type { GameState } from '../../src/sim/types';

interface MemoryStorage {
  restore: () => void;
  store: Map<string, string>;
}

function installMemoryStorage(): MemoryStorage {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  const previous = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  return {
    store,
    restore: () => {
      (globalThis as { localStorage?: unknown }).localStorage = previous;
    },
  };
}

function addTruck(sim: Simulation, name: string): number {
  const state = sim.state;
  const vehicle = addVehicle(
    sim.fleet,
    {
      name,
      transport: 'truck',
      typeId: SETTINGS.defaultTruckTypeId,
      tile: { x: 1, y: 1 },
    },
    () => state.nextId++,
  );
  return vehicle.id;
}

function addRoute(state: GameState, name: string): number {
  const id = state.nextId++;
  state.routes.push({ id, name, transport: 'truck', orders: [], groupId: null });
  return id;
}

function giveDelivery(state: GameState, refId: number, amount: number): void {
  recordDeliveryIncome(state, { amount, refId, note: 'Delivery at stop 1' });
}

function addLedgerEntry(
  state: GameState,
  day: number,
  category: string,
  amount: number,
): void {
  state.ledger.push({
    id: state.nextId++,
    day,
    category,
    amount,
    refId: null,
    note: `${category} row`,
  });
}

describe('ECO-020 awards from real company state', () => {
  test('each of the five awards pays once into cash with one news line', () => {
    const sim = Simulation.newGame(23);
    const state = sim.state;
    const truckId = addTruck(sim, 'Truck 1');
    const startMoney = state.money;

    // A fresh company triggers nothing.
    const none = applyGameAwards(state);
    expect(none.newlyAwarded).toEqual([]);
    expect(none.events).toEqual([]);
    expect(none.news).toEqual([]);
    expect(none.paid).toBe(0);
    expect(none.entries).toEqual([]);
    expect(state.money).toBe(startMoney);

    // 1. First delivery from the ledger.
    giveDelivery(state, truckId, 240);
    const first = applyGameAwards(state);
    expect(first.newlyAwarded.map((award) => award.id)).toEqual(['first_delivery']);
    expect(first.paid).toBe(100);
    expect(first.news).toEqual([
      {
        awardId: 'first_delivery',
        title: 'Award: First Delivery',
        message: 'Complete your first delivery. Reward paid: $100.',
        text: 'Award: First Delivery — Complete your first delivery. +$100',
        severity: 'good',
        dedupeKey: 'award:first_delivery',
        reward: 100,
        day: 0,
      },
    ]);
    expect(first.entries).toHaveLength(1);
    expect(first.entries[0]).toMatchObject({
      category: 'other_income',
      amount: 100,
      refId: null,
      note: 'Award: First Delivery',
    });
    expect(state.money).toBe(startMoney + 240 + 100);
    expect(first.state).toMatchObject({ awarded: ['first_delivery'], rewardsPaid: 100 });

    // A second pass pays nothing and adds no second news line.
    const again = applyGameAwards(state);
    expect(again.newlyAwarded).toEqual([]);
    expect(again.news).toEqual([]);
    expect(again.paid).toBe(0);
    expect(again.entries).toEqual([]);
    expect(state.money).toBe(startMoney + 240 + 100);
    expect(state.ledger.filter((entry) => entry.category === 'other_income')).toHaveLength(1);

    // 2. Ten deliveries.
    for (let i = 0; i < 9; i++) giveDelivery(state, truckId, 240);
    const ten = applyGameAwards(state);
    expect(ten.newlyAwarded.map((award) => award.id)).toEqual(['ten_deliveries']);
    expect(ten.paid).toBe(500);
    expect(ten.news.map((line) => line.dedupeKey)).toEqual(['award:ten_deliveries']);
    expect(ten.news[0]?.text).toBe('Award: Ten Deliveries — Complete ten deliveries. +$500');

    // 3 and 4. First route and three owned vehicles.
    addRoute(state, 'Grain run');
    addTruck(sim, 'Truck 2');
    addTruck(sim, 'Truck 3');
    const more = applyGameAwards(state);
    expect(more.newlyAwarded.map((award) => award.id)).toEqual(['first_route', 'fleet_starter']);
    expect(more.paid).toBe(150 + 300);
    expect(more.news.map((line) => line.dedupeKey)).toEqual(['award:first_route', 'award:fleet_starter']);
    expect(more.news.map((line) => line.text)).toEqual([
      'Award: First Route — Create your first route. +$150',
      'Award: Fleet Starter — Own three vehicles. +$300',
    ]);

    // 5. Company value of 100k.
    state.money = 100_000;
    state.company.cash = 100_000;
    const value = applyGameAwards(state);
    expect(value.newlyAwarded.map((award) => award.id)).toEqual(['company_value_100k']);
    expect(value.paid).toBe(1_000);
    expect(value.news).toHaveLength(1);
    expect(value.news[0]).toMatchObject({
      awardId: 'company_value_100k',
      title: 'Award: Rising Value',
      dedupeKey: 'award:company_value_100k',
      reward: 1_000,
    });
    expect(value.state.awarded).toEqual(DEFAULT_AWARDS.map((award) => award.id));
    expect(value.state.rewardsPaid).toBe(2_050);

    // Every award has exactly one ledger payout row and one news line in total.
    expect(state.ledger.filter((entry) => entry.category === 'other_income').map((entry) => entry.amount)).toEqual([
      100, 500, 150, 300, 1_000,
    ]);
    expect(awardNewsLines(value.events)).toEqual(value.news);
  });

  test('awards are deterministic for the same seed and actions', () => {
    const run = () => {
      const sim = Simulation.newGame(41);
      const state = sim.state;
      const truckId = addTruck(sim, 'Truck 1');
      giveDelivery(state, truckId, 250);
      addRoute(state, 'Line 1');
      const result = applyGameAwards(state);
      return { news: result.news, paid: result.paid, awards: result.state };
    };
    const first = run();
    const second = run();
    expect(second).toEqual(first);
    expect(first.paid).toBe(100 + 150);
  });

  test('award stats come from ledger deliveries, routes, owned vehicles and company value', () => {
    const sim = Simulation.newGame(31);
    const state = sim.state;
    const truckId = addTruck(sim, 'Truck 1');
    giveDelivery(state, truckId, 300);
    const routeId = addRoute(state, 'Line 1');
    expect(routeId).toBeGreaterThan(0);

    const stats = awardCompanyStats(state);
    expect(stats.deliveries).toBe(1);
    expect(stats.routes).toBe(1);
    expect(stats.vehiclesOwned).toBe(1);
    expect(stats.companyValue).toBeGreaterThanOrEqual(state.money);

    // A sold vehicle no longer counts as owned.
    state.vehicles[0]!.status = 'sold';
    expect(awardCompanyStats(state).vehiclesOwned).toBe(0);

    // Explicit company counters act as a floor and never lower derived progress.
    state.company.stats.deliveries = 7;
    state.company.stats.companyValue = 250_000;
    const tracked = awardCompanyStats(state);
    expect(tracked.deliveries).toBe(7);
    expect(tracked.companyValue).toBe(250_000);
  });

  test('a reload never pays an award twice', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(37);
      const state = sim.state;
      const truckId = addTruck(sim, 'Truck 1');
      giveDelivery(state, truckId, 240);
      addRoute(state, 'Line 1');
      const paid = applyGameAwards(state);
      expect(paid.newlyAwarded.map((award) => award.id)).toEqual(['first_delivery', 'first_route']);
      expect(paid.paid).toBe(250);
      const moneyAfterSave = state.money;
      const ledgerRows = state.ledger.length;

      // The save validates and keeps the optional awards root field.
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const reloaded = loaded.state;
      expect(getGameAwardState(reloaded).awarded).toEqual(['first_delivery', 'first_route']);
      expect(getGameAwardState(reloaded).rewardsPaid).toBe(250);

      // After the reload the same awards are already granted: no payout, no news line.
      const after = applyGameAwards(reloaded);
      expect(after.newlyAwarded).toEqual([]);
      expect(after.events).toEqual([]);
      expect(after.news).toEqual([]);
      expect(after.paid).toBe(0);
      expect(after.entries).toEqual([]);
      expect(reloaded.money).toBe(moneyAfterSave);
      expect(reloaded.ledger).toHaveLength(ledgerRows);

      // New progress after the reload still pays only the new award.
      for (let i = 0; i < 9; i++) giveDelivery(reloaded, truckId, 240);
      const later = applyGameAwards(reloaded);
      expect(later.newlyAwarded.map((award) => award.id)).toEqual(['ten_deliveries']);
      expect(later.paid).toBe(500);
      expect(later.news).toHaveLength(1);
    } finally {
      storage.restore();
    }
  });

  test('custom award definitions still pay once with one news line each', () => {
    const sim = Simulation.newGame(43);
    const state = sim.state;
    const definitions: AwardDefinition[] = [
      { id: 'first_step', name: 'First Step', description: 'Finish one route.', stat: 'routes', threshold: 1, reward: 25 },
      { id: 'big_step', name: 'Big Step', description: 'Finish two routes.', stat: 'routes', threshold: 2, reward: 0 },
      { id: 'long_step', name: 'L'.repeat(250), description: 'Finish three routes.', stat: 'routes', threshold: 3, reward: 10 },
    ];
    addRoute(state, 'Line 1');
    const startMoney = state.money;
    const result = applyGameAwards(state, { definitions });
    expect(result.newlyAwarded.map((award) => award.id)).toEqual(['first_step']);
    expect(result.paid).toBe(25);
    expect(result.entries.map((entry) => entry.amount)).toEqual([25]);
    expect(result.news.map((line) => line.text)).toEqual(['Award: First Step — Finish one route. +$25']);
    expect(state.money).toBe(startMoney + 25);

    addRoute(state, 'Line 2');
    const second = applyGameAwards(state, { definitions });
    expect(second.newlyAwarded.map((award) => award.id)).toEqual(['big_step']);
    expect(second.paid).toBe(0);
    expect(second.entries).toEqual([]);
    expect(second.news).toHaveLength(1);
    expect(second.news[0]).toMatchObject({ awardId: 'big_step', dedupeKey: 'award:big_step', reward: 0 });
    expect(second.state.awarded).toEqual(['first_step', 'big_step']);

    // A very long award name still pays and keeps the ledger note within its length limit.
    addRoute(state, 'Line 3');
    const third = applyGameAwards(state, { definitions });
    expect(third.newlyAwarded.map((award) => award.id)).toEqual(['long_step']);
    expect(third.paid).toBe(10);
    expect(third.entries).toHaveLength(1);
    expect(third.entries[0]?.note.length).toBe(200);
    expect(third.entries[0]?.note.startsWith('Award: LLL')).toBe(true);
    expect(third.state.awarded).toEqual(['first_step', 'big_step', 'long_step']);
  });

  test('bad award input is rejected before any payout', () => {
    expect(() => awardCompanyStats(null as never)).toThrow();
    expect(() => applyGameAwards(null as never)).toThrow('Award payout needs a game state.');
    const sim = Simulation.newGame(47);
    const state = sim.state;
    const malformed = { ...state, ledger: null } as unknown as GameState;
    expect(() => applyGameAwards(malformed)).toThrow('cash and a ledger');
    expect(() => awardNewsLines(null as never)).toThrow('Award events must be a list.');

    // A malformed stored award field is replaced by a fresh state.
    const holder = state as GameState & { awards?: unknown };
    holder.awards = { version: 1, awarded: 'nope', rewardsPaid: -4 };
    expect(getGameAwardState(state)).toEqual(createAwardState());
  });
});

describe('ECO-020 performance rating and league title', () => {
  test('league titles cover the rating range with OpenTTD-style bands', () => {
    const cases: Array<[number, string, string]> = [
      [-50, 'engineer', 'Engineer'],
      [0, 'engineer', 'Engineer'],
      [127, 'engineer', 'Engineer'],
      [128, 'traffic_manager', 'Traffic Manager'],
      [255, 'traffic_manager', 'Traffic Manager'],
      [256, 'transport_coordinator', 'Transport Coordinator'],
      [383, 'transport_coordinator', 'Transport Coordinator'],
      [384, 'route_supervisor', 'Route Supervisor'],
      [511, 'route_supervisor', 'Route Supervisor'],
      [512, 'director', 'Director'],
      [639, 'director', 'Director'],
      [640, 'chief_executive', 'Chief Executive'],
      [767, 'chief_executive', 'Chief Executive'],
      [768, 'chairperson', 'Chairperson'],
      [895, 'chairperson', 'Chairperson'],
      [896, 'president', 'President'],
      [959, 'president', 'President'],
      [960, 'tycoon', 'Tycoon'],
      [1000, 'tycoon', 'Tycoon'],
      [5000, 'tycoon', 'Tycoon'],
      [Number.NaN, 'engineer', 'Engineer'],
    ];
    for (const [rating, id, label] of cases) {
      expect(leagueTitleFor(rating)).toMatchObject({ id, label });
    }
    expect(LEAGUE_TITLES.map((title) => title.label)).toEqual([
      'Engineer',
      'Traffic Manager',
      'Transport Coordinator',
      'Route Supervisor',
      'Director',
      'Chief Executive',
      'Chairperson',
      'President',
      'Tycoon',
    ]);
    expect(LEAGUE_TITLES[0]?.min).toBe(0);
    expect(LEAGUE_TITLES[LEAGUE_TITLES.length - 1]?.max).toBe(RATING_RULES.maxRating);
    for (let i = 1; i < LEAGUE_TITLES.length; i++) {
      expect(LEAGUE_TITLES[i]!.min).toBe(LEAGUE_TITLES[i - 1]!.max + 1);
    }
  });

  test('rating parts add up to 1000 and score from company stats', () => {
    expect(RATING_PARTS.reduce((sum, part) => sum + part.maxPoints, 0)).toBe(RATING_RULES.maxRating);

    // A debt-free company with nothing else scores only the debt part.
    const empty = calculatePerformanceRating({
      vehicles: 0,
      stations: 0,
      lowestVehicleProfit: 0,
      lowestQuarterlyRevenue: 0,
      highestQuarterlyRevenue: 0,
      deliveries: 0,
      routes: 0,
      cash: 0,
      debt: 0,
    });
    expect(empty.rating).toBe(50);
    expect(empty).toMatchObject({ title: 'engineer', titleLabel: 'Engineer' });
    expect(empty.parts).toHaveLength(RATING_PARTS.length);
    expect(empty.parts.find((part) => part.id === 'debt')).toMatchObject({ points: 50, maxPoints: 50, value: 0 });
    expect(empty.parts.filter((part) => part.id !== 'debt').every((part) => part.points === 0)).toBe(true);

    // Hitting every target gives the full 1000 and the top title.
    const targets: RatingStats = {
      vehicles: 20,
      stations: 20,
      lowestVehicleProfit: 5_000,
      lowestQuarterlyRevenue: 25_000,
      highestQuarterlyRevenue: 100_000,
      deliveries: 500,
      routes: 8,
      cash: 1_000_000,
      debt: 0,
    };
    const full = calculatePerformanceRating(targets);
    expect(full.rating).toBe(1000);
    expect(full).toMatchObject({ title: 'tycoon', titleLabel: 'Tycoon' });
    for (const part of full.parts) expect(part.points).toBe(part.maxPoints);
    expect(targets).toEqual({
      vehicles: 20,
      stations: 20,
      lowestVehicleProfit: 5_000,
      lowestQuarterlyRevenue: 25_000,
      highestQuarterlyRevenue: 100_000,
      deliveries: 500,
      routes: 8,
      cash: 1_000_000,
      debt: 0,
    });

    // Partial progress scores part by part; a loss and debt lower the score.
    const partial = calculatePerformanceRating({
      vehicles: 10, // 50
      stations: 5, // 25
      lowestVehicleProfit: -400, // 0
      lowestQuarterlyRevenue: 12_500, // 25
      highestQuarterlyRevenue: 50_000, // 50
      deliveries: 250, // 200
      routes: 4, // 25
      cash: 500_000, // 25
      debt: 25_000, // 25
    });
    const points = Object.fromEntries(partial.parts.map((part) => [part.id, part.points]));
    expect(points).toEqual({
      vehicles: 50,
      stations: 25,
      lowestVehicleProfit: 0,
      lowestQuarterlyRevenue: 25,
      highestQuarterlyRevenue: 50,
      deliveries: 200,
      routes: 25,
      cash: 25,
      debt: 25,
    });
    expect(partial.rating).toBe(425);
    expect(partial).toMatchObject({ title: 'route_supervisor', titleLabel: 'Route Supervisor' });
    expect(partial.parts.find((part) => part.id === 'lowestVehicleProfit')).toMatchObject({
      value: -400,
      points: 0,
      maxPoints: 100,
      target: 5_000,
    });

    // Values above a target cap; debt at or above the debt target scores zero.
    const capped = calculatePerformanceRating({ ...targets, vehicles: 200, cash: 9_000_000, debt: 80_000 });
    expect(capped.parts.find((part) => part.id === 'debt')?.points).toBe(0);
    expect(capped.rating).toBe(950);
    expect(capped.title).toBe('president');
    expect(capped.titleLabel).toBe('President');

    // Missing fields count as zero, and the calculation is deterministic. Null stats are a
    // debt-free company with nothing else, so only the 50 debt points score.
    expect(calculatePerformanceRating({ vehicles: 20 }).rating).toBe(100 + 50);
    expect(calculatePerformanceRating(null).rating).toBe(50);
    expect(calculatePerformanceRating({ vehicles: 20 })).toEqual(calculatePerformanceRating({ vehicles: 20 }));
  });

  test('rating stats come from real company state', () => {
    const sim = Simulation.newGame(29);
    const state = sim.state;
    const first = addTruck(sim, 'Truck 1');
    const second = addTruck(sim, 'Truck 2');
    const sold = addTruck(sim, 'Truck 3');
    const vehicles = state.vehicles;
    const firstRow = vehicles.find((vehicle) => vehicle.id === first)!;
    const secondRow = vehicles.find((vehicle) => vehicle.id === second)!;
    const soldRow = vehicles.find((vehicle) => vehicle.id === sold)!;
    firstRow.incomeTotal = 900;
    firstRow.runningCostTotal = 100;
    secondRow.incomeTotal = 200;
    secondRow.runningCostTotal = 500;
    soldRow.status = 'sold';
    soldRow.incomeTotal = 50_000;

    // Stops: one truck stop, two rail stations, two docks (a boatyard is a depot) and one airport (a hangar is a depot).
    state.stations.push({ id: state.nextId++, tile: { x: 1, y: 1 }, orientation: 0, industryId: null, waiting: 0 });
    state.railStations = { version: 1, stations: [{}, {}] } as unknown as NonNullable<GameState['railStations']>;
    state.docks = {
      version: 1,
      docks: [{ kind: 'cargo_harbour' }, { kind: 'river_dock' }, { kind: 'boatyard' }],
    } as unknown as NonNullable<GameState['docks']>;
    state.airports = {
      version: 1,
      airports: [{ kind: 'airstrip' }, { kind: 'hangar' }],
    } as unknown as NonNullable<GameState['airports']>;

    addRoute(state, 'Line 1');
    addRoute(state, 'Line 2');

    // Ledger rows over four quarters with day 300 as "today" (quarter 3 covers days 270..359).
    state.day = 300;
    addLedgerEntry(state, 10, 'delivery', 1_000);
    addLedgerEntry(state, 20, 'contract_reward', 2_000);
    addLedgerEntry(state, 30, 'loan_received', 50_000);
    addLedgerEntry(state, 40, 'vehicle_sale', 5_000);
    addLedgerEntry(state, 100, 'delivery', 7_000);
    addLedgerEntry(state, 150, 'other_income', 2_500);
    addLedgerEntry(state, 190, 'delivery', 4_000);
    addLedgerEntry(state, 290, 'delivery', 6_000);
    addLedgerEntry(state, 310, 'delivery', 777); // later than today: ignored
    addLedgerEntry(state, 10, 'running_cost', -400); // expense: ignored
    state.unlocks.milestones.deliveries = 9;
    state.company.debt = 1_500;

    const before = JSON.stringify(state);
    const stats = collectRatingStats(state);
    expect(JSON.stringify(state)).toBe(before);
    expect(stats).toEqual({
      vehicles: 2,
      stations: 6,
      lowestVehicleProfit: -300,
      lowestQuarterlyRevenue: 3_000,
      highestQuarterlyRevenue: 9_500,
      deliveries: 9,
      routes: 2,
      cash: 50_000,
      debt: 1_500,
    });

    // Without the milestone floor the ledger delivery rows set the count.
    state.unlocks.milestones.deliveries = 0;
    expect(collectRatingStats(state).deliveries).toBe(5);

    // Four quarters later the first quarters drop out of the window: day 450 covers quarters
    // 2..5, so the 3,000 and 9,500 quarters are gone and quarter 3 now holds 6,000 + 777.
    state.day = 360 + RATING_DAYS_PER_QUARTER; // day 450: quarters 2..5
    const later = collectRatingStats(state);
    expect(later.lowestQuarterlyRevenue).toBe(0);
    expect(later.highestQuarterlyRevenue).toBe(6_777);

    // The current rating uses the same stats.
    const live = currentPerformanceRating(state);
    expect(live).toEqual(calculatePerformanceRating(later));
    expect(live.rating).toBeGreaterThan(0);
    expect(live.rating).toBeLessThanOrEqual(RATING_RULES.maxRating);

    expect(() => collectRatingStats(null)).toThrow('Rating stats need a game state.');
  });

  test('monthly rating recomputes once per month from live stats', () => {
    expect(monthForDay(0)).toBe(0);
    expect(monthForDay(29)).toBe(0);
    expect(monthForDay(30)).toBe(1);
    expect(monthForDay(59)).toBe(1);
    expect(monthForDay(60)).toBe(2);
    expect(monthForDay(-5)).toBe(0);

    const sim = Simulation.newGame(53);
    const state = sim.state;

    // Day 0: a new company with 50k cash and no debt scores 53 (3 cash points + 50 debt points).
    const first = recomputeMonthlyRating(state);
    expect(first.changed).toBe(true);
    expect(first.month).toBe(0);
    expect(first.replaced).toBeNull();
    expect(first.current).toEqual({
      month: 0,
      day: 0,
      rating: 53,
      title: 'engineer',
      titleLabel: 'Engineer',
    });
    expect(first.performance).toEqual(calculatePerformanceRating(collectRatingStats(state)));
    expect(first.performance?.rating).toBe(53);
    expect(getGameRatingState(state)).toEqual({
      version: 1,
      lastMonth: 0,
      current: first.current,
      history: [],
    });

    // The same month does not recompute or add a snapshot.
    state.day = 12;
    const same = recomputeMonthlyRating(state);
    expect(same.changed).toBe(false);
    expect(same.current).toEqual(first.current);
    expect(same.replaced).toBeNull();
    expect(same.performance).toBeNull();
    expect(getGameRatingState(state).history).toEqual([]);

    // Grow the company, then roll into month 1.
    const truckId = addTruck(sim, 'Truck 1');
    addTruck(sim, 'Truck 2');
    addTruck(sim, 'Truck 3');
    addRoute(state, 'Line 1');
    for (let i = 0; i < 4; i++) giveDelivery(state, truckId, 1_000);
    state.money = 200_000;
    state.company.cash = 200_000;
    state.day = 30;
    const second = recomputeMonthlyRating(state);
    expect(second.changed).toBe(true);
    expect(second.month).toBe(1);
    expect(second.replaced).toEqual(first.current);
    expect(second.state.history).toEqual([first.current]);
    const expected = calculatePerformanceRating(collectRatingStats(state));
    expect(second.performance).toEqual(expected);
    expect(second.current).toEqual({
      month: 1,
      day: 30,
      rating: expected.rating,
      title: expected.title,
      titleLabel: expected.titleLabel,
    });
    expect(second.current.rating).toBe(88);
    expect(second.current.rating).toBeGreaterThan(first.current.rating);
    expect(second.state).toEqual({
      version: 1,
      lastMonth: 1,
      current: second.current,
      history: [first.current],
    });

    // Repeated calls in month 1 change nothing.
    state.day = 59;
    const repeated = recomputeMonthlyRating(state);
    expect(repeated.changed).toBe(false);
    expect(repeated.current).toEqual(second.current);
    expect(getGameRatingState(state).history).toHaveLength(1);

    // Month 2 recomputes again and keeps both older snapshots.
    state.day = 60;
    const third = recomputeMonthlyRating(state);
    expect(third.changed).toBe(true);
    expect(third.month).toBe(2);
    expect(third.state.history).toEqual([first.current, second.current]);
    expect(third.current.rating).toBe(currentPerformanceRating(state).rating);
    expect(third.current).toMatchObject({ month: 2, day: 60 });
    expect(leagueTitleFor(third.current.rating).label).toBe(third.current.titleLabel);
  });

  test('monthly history is capped and a save reload never duplicates a month', () => {
    const storage = installMemoryStorage();
    try {
      const sim = Simulation.newGame(61);
      const state = sim.state;
      for (let month = 0; month <= RATING_RULES.historyLimit + 2; month++) {
        state.day = month * RATING_RULES.daysPerMonth;
        const result = recomputeMonthlyRating(state);
        expect(result.changed).toBe(true);
        expect(result.month).toBe(month);
      }
      const ratingState = getGameRatingState(state);
      expect(ratingState.lastMonth).toBe(RATING_RULES.historyLimit + 2);
      expect(ratingState.current?.month).toBe(RATING_RULES.historyLimit + 2);
      expect(ratingState.history).toHaveLength(RATING_RULES.historyLimit);
      expect(ratingState.history.map((record) => record.month)).toEqual(
        Array.from({ length: RATING_RULES.historyLimit }, (_, index) => index + 2),
      );

      // Save and reload keep the rating state and never add a second snapshot for the month.
      expect(saveGame(state)).toEqual({ ok: true });
      const loaded = loadGame();
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const reloaded = loaded.state;
      expect(getGameRatingState(reloaded)).toEqual(ratingState);
      const afterReload = recomputeMonthlyRating(reloaded);
      expect(afterReload.changed).toBe(false);
      expect(afterReload.current).toEqual(ratingState.current);
      expect(afterReload.state.history).toHaveLength(RATING_RULES.historyLimit);

      // The next month after the reload stores exactly one new snapshot.
      const nextDay = (RATING_RULES.historyLimit + 3) * RATING_RULES.daysPerMonth;
      reloaded.day = nextDay;
      const next = recomputeMonthlyRating(reloaded);
      expect(next.changed).toBe(true);
      expect(next.month).toBe(RATING_RULES.historyLimit + 3);
      expect(next.replaced).toEqual(ratingState.current);
      expect(next.state.history).toHaveLength(RATING_RULES.historyLimit);
      expect(next.state.history.map((record: MonthlyRatingRecord) => record.month)).toEqual(
        Array.from({ length: RATING_RULES.historyLimit }, (_, index) => index + 3),
      );
    } finally {
      storage.restore();
    }
  });

  test('rating state is validated and repaired from bad saves', () => {
    expect(normalizeRatingState(null)).toEqual(createRatingState());
    expect(normalizeRatingState('nope')).toEqual(createRatingState());
    const repaired = normalizeRatingState({
      version: 1,
      lastMonth: 4,
      current: { month: 4, day: 130, rating: 9999, title: 'engineer', titleLabel: 'Engineer' },
      history: [
        { month: 2, day: 70, rating: -5, title: 'tycoon', titleLabel: 'Tycoon' },
        { month: 'x' },
        { month: 3, day: 100, rating: 300, title: 'route_supervisor', titleLabel: 'Route Supervisor' },
      ],
    });
    expect(repaired.current).toEqual({ month: 4, day: 130, rating: 1000, title: 'tycoon', titleLabel: 'Tycoon' });
    expect(repaired.history).toEqual([
      { month: 2, day: 70, rating: 0, title: 'engineer', titleLabel: 'Engineer' },
      { month: 3, day: 100, rating: 300, title: 'transport_coordinator', titleLabel: 'Transport Coordinator' },
    ]);
    expect(repaired.lastMonth).toBe(4);
    expect(repaired.version).toBe(1);

    const sim = Simulation.newGame(67);
    const state = sim.state;
    const holder = state as GameState & { rating?: unknown };
    holder.rating = { version: 1, lastMonth: 'bad', current: null, history: [] };
    expect(getGameRatingState(state)).toEqual(createRatingState());

    expect(() => recomputeMonthlyRating(null as never)).toThrow('Monthly rating needs a game state.');
    const badDay = { ...state, day: -1 } as GameState;
    expect(() => recomputeMonthlyRating(badDay)).toThrow('non-negative game day');
    expect(validateGameState(JSON.parse(JSON.stringify(state)))).not.toBeNull();
  });
});
