import { describe, expect, test } from 'bun:test';
import { getTownType } from '../../src/data/towns';
import { TOWN_DEMAND_RATES } from '../../src/sim/towns/demand';
import {
  advanceTownDemandDays,
  deliverToTownDemand,
  getTownDemandProgress,
  townDemandRating,
  townDemandTotals,
} from '../../src/sim/towns/demand';
import {
  advanceMailProductionDays,
  collectMailFromPostOffice,
  createMailProductionWorld,
  deliverMailToSortingHub,
  deliverMailToTown,
  mailStockAtPostOffice,
} from '../../src/sim/towns/mail';
import { validateMailData } from '../../src/data/cargo/mail';
import {
  TOWN_RATING_LABELS,
  gameTick,
  recordTownService,
  townRating,
  townRatingView,
} from '../../src/sim/towns/rating';
import {
  TOWN_NEWS_RULES,
  getTownNews,
  refreshTownNews,
  townNewsFeed,
  validateTownNewsState,
} from '../../src/sim/towns/news';
import { getTownGrowth, getTownGrowthProgress } from '../../src/sim/towns/growth';
import { productionStock } from '../../src/sim/cargo/production';
import type { GameState, TileCoord, TownBuilding, TownKind, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const VILLAGE_CENTER: TileCoord = { x: 7, y: 7 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeState(size: number, towns: TownState[]): GameState {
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

function makeVillageWorld(): GameState {
  return makeState(15, [
    {
      id: 1,
      name: 'Testville',
      kind: 'village',
      tile: { ...VILLAGE_CENTER },
      buildings: [makeBuilding(VILLAGE_CENTER)],
    },
  ]);
}

function makeTown(id: number, name: string, kind: TownKind, tile: TileCoord): TownState {
  return {
    id,
    name,
    kind,
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function assertTownConnected(town: TownState): void {
  const tiles = new Set(town.buildings.map((building) => tileKey(building.tile)));
  expect(tiles.size).toBe(town.buildings.length);
  expect(tiles.has(tileKey(town.tile))).toBe(true);
  const visited = new Set<string>([tileKey(town.tile)]);
  const queue: TileCoord[] = [{ ...town.tile }];
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const key = tileKey({ x: current.x + dx, y: current.y + dy });
      if (!tiles.has(key) || visited.has(key)) continue;
      visited.add(key);
      queue.push({ x: current.x + dx, y: current.y + dy });
    }
  }
  expect(visited.size).toBe(tiles.size);
}

function maxBuildableTiles(kind: TownKind): number {
  const type = getTownType(kind);
  const radius = type.radius + 0.4;
  const limit = Math.ceil(radius);
  let count = 0;
  for (let y = -limit; y <= limit; y++) {
    for (let x = -limit; x <= limit; x++) {
      if (Math.hypot(x, y) <= radius) count += 1;
    }
  }
  return count;
}

describe('TWN-008 town growth tests and balance', () => {
  test('demand, mail, rating and news work together with daily town service', () => {
    // Mail production chain: seeded world, post office pickup, sorting hub delivery.
    expect(validateMailData()).toEqual([]);
    const mailWorld = createMailProductionWorld(7);
    advanceMailProductionDays(mailWorld, 2);
    expect(mailStockAtPostOffice(mailWorld, 'mail')).toBe(3);
    expect(mailStockAtPostOffice(mailWorld, 'parcels')).toBe(3);
    expect(collectMailFromPostOffice(mailWorld, 'mail', 2)).toEqual({ taken: 2, remaining: 1 });
    expect(deliverMailToSortingHub(mailWorld, 'mail', 2)).toEqual({ accepted: 2, rejected: 0 });
    expect(productionStock(mailWorld, 'sorting_hub', 'mail')).toBe(2);
    const consumed = advanceMailProductionDays(mailWorld, 1);
    expect(consumed.consumed.sorting_hub?.mail ?? 0).toBeGreaterThan(0);
    expect(productionStock(mailWorld, 'sorting_hub', 'mail')).toBeLessThan(2);

    // Town world: seed the news baseline before anything changes.
    const state = makeVillageWorld();
    expect(refreshTownNews(state)).toEqual([]);
    expect(getTownNews(state).items).toEqual([]);

    // Fresh village rating starts at 30 (Poor) with neutral demand history.
    const freshRating = townRatingView(state, 1);
    expect(freshRating.rating).toBe(30);
    expect(freshRating.label).toBe('poor');
    expect(freshRating.labelText).toBe(TOWN_RATING_LABELS.poor);

    // Day 1: supply the full village daily demand (food 2, goods 1, fuel 1, mail 1).
    const mailDelivery = deliverMailToTown(state, 1, 'mail', 1);
    expect(mailDelivery.category).toBe('mail');
    expect(mailDelivery.stock).toBe(1);
    expect(mailDelivery.growth.growthPointsEarned).toBe(1);
    expect(deliverToTownDemand(state, 1, 'bread', 2).growth.growthPointsEarned).toBe(2);
    expect(deliverToTownDemand(state, 1, 'goods', 1).growth.growthPointsEarned).toBe(2);
    expect(deliverToTownDemand(state, 1, 'fuel', 1).growth.growthPointsEarned).toBe(1);
    expect(getTownDemandProgress(state, 1).stock).toEqual({ food: 2, goods: 1, fuel: 1, mail: 1 });

    const dayOne = advanceTownDemandDays(state, 1, 1);
    expect(dayOne.days).toHaveLength(1);
    expect(dayOne.days[0].demand).toEqual(TOWN_DEMAND_RATES.village);
    expect(dayOne.days[0].consumed).toEqual(TOWN_DEMAND_RATES.village);
    expect(dayOne.days[0].shortage).toEqual({ food: 0, goods: 0, fuel: 0, mail: 0 });
    expect(dayOne.days[0].satisfaction).toBe(1);
    expect(dayOne.settledDays).toBe(1);
    const progress = getTownDemandProgress(state, 1);
    expect(progress.fullDays).toBe(1);
    expect(progress.shortageDays).toBe(0);
    expect(progress.stock).toEqual({ food: 0, goods: 0, fuel: 0, mail: 0 });
    expect(progress.consumed).toEqual(TOWN_DEMAND_RATES.village);
    expect(progress.deliveredByCargo).toEqual({ mail: 1, bread: 2, goods: 1, fuel: 1 });
    expect(townDemandTotals(state, 1).totalShortage).toBe(0);
    expect(townDemandRating(state, 1)).toBe(100);
    expect(state.towns[0].buildings).toHaveLength(1);

    // Rating: 8 reliable visits in the 20-day window lift the local rating to 100.
    state.day = 1;
    state.tickInDay = 0;
    for (let i = 0; i < 8; i++) {
      recordTownService(state, 1, { reliability: 1 });
    }
    const rated = townRatingView(state, 1);
    expect(rated.visitsInWindow).toBe(8);
    expect(rated.frequencyScore).toBe(1);
    expect(rated.reliabilityScore).toBe(1);
    expect(rated.demandScore).toBe(1);
    expect(rated.rating).toBe(100);
    expect(rated.label).toBe('excellent');
    expect(rated.labelText).toBe(TOWN_RATING_LABELS.excellent);
    expect(rated.growthFactor).toBe(1.25);
    expect(rated.growthPointsPerBuilding).toBe(5);
    expect(townRating(state, 1)).toBe(100);

    // One more mail reaches the 5-point rating-adjusted threshold and grows the town.
    const growthDelivery = deliverMailToTown(state, 1, 'mail', 1);
    expect(growthDelivery.growthThreshold).toBe(6);
    expect(growthDelivery.growth.growthPointsEarned).toBe(1);
    expect(growthDelivery.growth.buildingsAdded).toHaveLength(1);
    expect(growthDelivery.growth.unspentGrowthPoints).toBe(1);
    expect(state.towns[0].buildings).toHaveLength(2);
    expect(getTownGrowthProgress(state, 1).supply.growthPoints).toBe(7);
    expect(getTownGrowthProgress(state, 1).spentGrowthPoints).toBe(6);
    expect(getTownGrowthProgress(state, 1).buildingsAdded).toBe(1);
    expect(getTownGrowth(state).towns['1'].buildingsAdded).toBe(1);

    // News: growth and the rating rise emit once; a second refresh adds nothing.
    const firstNews = refreshTownNews(state);
    expect(firstNews.map((item) => item.kind)).toEqual(['growth', 'rating']);
    expect(firstNews[0].title).toBe('Testville grew');
    expect(firstNews[0].message).toBe('Added 1 new building (2 total).');
    expect(firstNews[0].severity).toBe('good');
    expect(firstNews[0].data).toEqual({ buildingsAdded: 1, totalBuildings: 2 });
    expect(firstNews[1].kind).toBe('rating');
    expect(firstNews[1].title).toBe('Testville rating up');
    expect(firstNews[1].severity).toBe('good');
    expect(firstNews[1].data.oldRating).toBe(30);
    expect(firstNews[1].data.newRating).toBe(100);
    expect(firstNews[1].data.oldLabel).toBe('Poor');
    expect(firstNews[1].data.newLabel).toBe('Excellent');
    expect(firstNews[1].message).toBe('Rating changed from 30 (Poor) to 100 (Excellent).');
    expect(refreshTownNews(state)).toEqual([]);
    expect(getTownNews(state).items).toHaveLength(2);

    // Day 2 with no new supply: the one mail in stock is eaten, food/goods/fuel are short.
    advanceTownDemandDays(state, 1, 1);
    state.day = 2;
    state.tickInDay = 0;
    const dayTwoProgress = getTownDemandProgress(state, 1);
    expect(dayTwoProgress.shortage).toEqual({ food: 2, goods: 1, fuel: 1, mail: 0 });
    expect(dayTwoProgress.lastDayShortage).toBe(4);
    expect(townDemandTotals(state, 1).totalShortage).toBe(4);
    expect(townDemandRating(state, 1)).toBeLessThan(100);

    const secondNews = refreshTownNews(state);
    expect(secondNews.map((item) => item.kind)).toEqual(['shortage', 'rating']);
    expect(secondNews[0].title).toBe('Testville shortage');
    expect(secondNews[0].message).toBe('Shortage of 4 demand units (4 total).');
    expect(secondNews[0].severity).toBe('warning');
    expect(secondNews[0].data).toEqual({ shortageDelta: 4, totalShortage: 4 });
    expect(secondNews[1].kind).toBe('rating');
    expect(secondNews[1].title).toBe('Testville rating down');
    expect(secondNews[1].severity).toBe('warning');
    expect(secondNews[1].data.oldRating).toBe(100);
    expect(secondNews[1].data.newRating).toBe(townRatingView(state, 1).rating);
    expect(secondNews[1].data.newRating as number).toBeLessThan(100);
    expect(refreshTownNews(state)).toEqual([]);

    const feed = townNewsFeed(state);
    expect(feed.total).toBe(4);
    expect(feed.items.map((item) => item.id)).toEqual([4, 3, 2, 1]);
    expect(feed.counts).toEqual({ growth: 1, shortage: 1, rating: 2 });
    expect(feed.latestId).toBe(4);
    expect(validateTownNewsState(getTownNews(state), state.towns)).toEqual([]);
    expect(getTownNews(state).items.length).toBeLessThanOrEqual(TOWN_NEWS_RULES.maxItems);
  });

  test('20-year soak: town growth is neither runaway nor stagnant', () => {
    const SIZE = 45;
    const DAYS = 20 * 365;
    const years = 20;
    const specs: Array<{ id: number; kind: TownKind; tile: TileCoord; interval: number }> = [
      { id: 1, kind: 'village', tile: { x: 10, y: 10 }, interval: 120 },
      { id: 2, kind: 'town', tile: { x: 22, y: 22 }, interval: 60 },
      { id: 3, kind: 'city', tile: { x: 35, y: 35 }, interval: 28 },
    ];
    const state = makeState(SIZE, [
      makeTown(1, 'Soak Village', 'village', specs[0].tile),
      makeTown(2, 'Soak Town', 'town', specs[1].tile),
      makeTown(3, 'Soak City', 'city', specs[2].tile),
    ]);
    const ticksPerDay = 16;
    expect(ticksPerDay).toBeGreaterThan(0);

    // Baseline news snapshots before the soak starts.
    expect(refreshTownNews(state)).toEqual([]);

    const blockLength = 5 * 365;
    const blockCounts = new Map<number, number[]>([
      [1, [1]],
      [2, [1]],
      [3, [1]],
    ]);
    const deliveries = new Map<number, number>([
      [1, 0],
      [2, 0],
      [3, 0],
    ]);

    for (let day = 1; day <= DAYS; day++) {
      for (const spec of specs) {
        if (day % spec.interval === 0) {
          // One goods unit = 2 growth points, delivered at a steady service interval
          // scaled to town size: village every 120 days, town every 60, city every 28.
          const delivery = deliverToTownDemand(state, spec.id, 'goods', 1);
          expect(delivery.growth.growthPointsEarned).toBe(2);
          deliveries.set(spec.id, (deliveries.get(spec.id) ?? 0) + 1);
          recordTownService(state, spec.id, {
            tick: day * ticksPerDay,
            reliability: 0.85,
          });
        }
        advanceTownDemandDays(state, spec.id, 1);
      }
      state.day = day;
      state.tickInDay = 0;

      // Refresh news quarterly so the 20-year soak also keeps the saved feed bounded.
      if (day % 90 === 0) refreshTownNews(state);

      if (day % blockLength === 0) {
        for (const spec of specs) {
          const town = state.towns.find((item) => item.id === spec.id);
          blockCounts.get(spec.id)?.push(town?.buildings.length ?? 0);
        }
      }
    }

    const finalCounts = new Map<number, number>();
    const caps = new Map<TownKind, number>();
    for (const spec of specs) {
      const town = state.towns.find((item) => item.id === spec.id);
      if (!town) throw new Error(`Missing town ${spec.id}`);
      const type = getTownType(spec.kind);
      const cap = maxBuildableTiles(spec.kind);
      caps.set(spec.kind, cap);
      const blocks = blockCounts.get(spec.id) ?? [];
      expect(blocks).toHaveLength(5);
      finalCounts.set(spec.id, town.buildings.length);

      // Not stagnant: every 5-year block adds at least one building through year 20.
      for (let i = 1; i < blocks.length; i++) {
        expect(blocks[i]).toBeGreaterThan(blocks[i - 1]);
      }
      // Not runaway: final size stays near the design target and below the land cap.
      expect(town.buildings.length).toBeGreaterThanOrEqual(type.buildings);
      expect(town.buildings.length).toBeLessThanOrEqual(type.buildings * 1.35);
      expect(town.buildings.length).toBeLessThan(cap);
      expect(town.buildings.length).toBeLessThanOrEqual(type.buildings * 1.35 + 1);
      // Every building is inside the town growth radius and the town stays connected.
      const radius = type.radius + 0.4;
      for (const building of town.buildings) {
        const distance = Math.hypot(
          building.tile.x - town.tile.x,
          building.tile.y - town.tile.y,
        );
        expect(distance).toBeLessThanOrEqual(radius + 1e-9);
        expect(building.tile.x).toBeGreaterThanOrEqual(0);
        expect(building.tile.y).toBeGreaterThanOrEqual(0);
        expect(building.tile.x).toBeLessThan(SIZE);
        expect(building.tile.y).toBeLessThan(SIZE);
      }
      assertTownConnected(town);
      const growth = getTownGrowthProgress(state, spec.id);
      expect(Number.isFinite(growth.supply.growthPoints)).toBe(true);
      expect(growth.spentGrowthPoints).toBeLessThanOrEqual(growth.supply.growthPoints);
      expect(growth.buildingsAdded).toBe(town.buildings.length - 1);
      expect(growth.supply.growthPoints).toBe((deliveries.get(spec.id) ?? 0) * 2);
    }

    // Growth rate per year stays moderate and does not explode.
    const totalFinal = specs.reduce((sum, spec) => sum + (finalCounts.get(spec.id) ?? 0), 0);
    expect(totalFinal).toBeGreaterThan(0);
    expect(totalFinal).toBeLessThan(200);

    // The saved news feed stayed bounded and valid during the long soak.
    const news = getTownNews(state);
    expect(news.items.length).toBeLessThanOrEqual(TOWN_NEWS_RULES.maxItems);
    expect(news.dedupeKeys.length).toBeLessThanOrEqual(TOWN_NEWS_RULES.maxDedupeKeys);
    expect(validateTownNewsState(news, state.towns)).toEqual([]);
    const growthEvents = news.items.filter((item) => item.kind === 'growth');
    expect(growthEvents.length).toBeGreaterThan(0);
    expect(new Set(growthEvents.map((item) => item.townId)).size).toBe(3);
    const feed = townNewsFeed(state, { limit: 10 });
    expect(feed.total).toBe(news.items.length);
    expect(feed.items).toHaveLength(10);

    const reportParts = specs.map((spec) => {
      const type = getTownType(spec.kind);
      const blocks = blockCounts.get(spec.id) ?? [];
      return `${spec.kind} ${blocks[0]}->${finalCounts.get(spec.id)}/${type.buildings} target (5y blocks ${blocks.join('/')}, cap ${caps.get(spec.kind)})`;
    });
    const report =
      `TWN-008 town growth 20-year soak (${DAYS} days, daily demand settled, goods every 120/60/28 days, news quarterly): ` +
      `${reportParts.join('; ')}; news items ${news.items.length} (cap ${TOWN_NEWS_RULES.maxItems}), ` +
      `dedupe keys ${news.dedupeKeys.length}, growth news ${growthEvents.length}.`;
    console.log(report);
  });
});
