import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  TOWN_NEWS_KINDS,
  TOWN_NEWS_KIND_LABELS,
  TOWN_NEWS_RULES,
  addTownNewsItem,
  createTownNewsState,
  getTownNews,
  loadTownNews,
  refreshTownNews,
  saveTownNews,
  townNewsFeed,
  townNewsForTown,
  validateTownNewsState,
  type TownNewsDraft,
  type TownNewsFeed,
  type TownNewsState,
} from '../../src/sim/towns/news';
import { advanceTownDemandDays, deliverToTownDemand } from '../../src/sim/towns/demand';
import { recordTownService } from '../../src/sim/towns/rating';
import { gameTick, townRatingView } from '../../src/sim/towns/rating';
import {
  TownNewsPanel,
  formatTownNewsLine,
  formatTownNewsSummary,
  townNewsKindLabel,
} from '../../src/ui/panels/news';
import type { GameState, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const CENTER = { x: 7, y: 7 };

function makeBuilding(tile: { x: number; y: number }): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(): GameState {
  const size = 15;
  const town: TownState = {
    id: 1,
    name: 'Testville',
    kind: 'village',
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

function eventScenario(state: GameState) {
  // Baseline: first refresh stores snapshots and emits nothing.
  const baseline = refreshTownNews(state);
  // Growth: 8 mail units = 8 growth points = one new village building.
  const delivered = deliverToTownDemand(state, 1, 'mail', 8);
  const growthItems = refreshTownNews(state);
  // Shortage + rating change: one day settles with no food, goods or fuel.
  advanceTownDemandDays(state, 1, 1);
  state.day = 1;
  state.tickInDay = 0;
  const dayItems = refreshTownNews(state);
  // Rating recovery: 8 reliable visits in the window lift the local rating.
  for (let i = 0; i < 8; i++) recordTownService(state, 1, { reliability: 1 });
  const ratingItems = refreshTownNews(state);
  return { baseline, delivered, growthItems, dayItems, ratingItems };
}

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  readonly dataset: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  private readonly listeners = new Map<string, Array<(event: Event) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((item) => item !== listener),
    );
  }
}

describe('TWN-007 town news and events', () => {
  test('town growth, shortages and rating changes emit news items', () => {
    const state = makeTownWorld();
    const scenario = eventScenario(state);
    expect(scenario.baseline).toEqual([]);
    expect(scenario.delivered.growth.buildingsAdded).toHaveLength(1);

    // Growth item.
    expect(scenario.growthItems).toHaveLength(1);
    const growth = scenario.growthItems[0];
    expect(growth.id).toBe(1);
    expect(growth.kind).toBe('growth');
    expect(growth.townId).toBe(1);
    expect(growth.townName).toBe('Testville');
    expect(growth.day).toBe(0);
    expect(growth.tick).toBe(0);
    expect(growth.title).toBe('Testville grew');
    expect(growth.message).toBe('Added 1 new building (2 total).');
    expect(growth.severity).toBe('good');
    expect(growth.dedupeKey).toBe('growth:1:1:2');
    expect(growth.data).toEqual({ buildingsAdded: 1, totalBuildings: 2 });

    // Shortage and rating change from one settled day with missing stock.
    expect(scenario.dayItems.map((item) => item.kind)).toEqual(['shortage', 'rating']);
    const shortage = scenario.dayItems[0];
    expect(shortage.id).toBe(2);
    expect(shortage.day).toBe(1);
    expect(shortage.title).toBe('Testville shortage');
    expect(shortage.message).toBe('Shortage of 4 demand units (4 total).');
    expect(shortage.severity).toBe('warning');
    expect(shortage.data).toEqual({ shortageDelta: 4, totalShortage: 4 });
    expect(shortage.dedupeKey).toBe('shortage:1:1:4');

    const ratingDown = scenario.dayItems[1];
    expect(ratingDown.id).toBe(3);
    expect(ratingDown.kind).toBe('rating');
    expect(ratingDown.title).toBe('Testville rating down');
    expect(ratingDown.severity).toBe('warning');
    expect(ratingDown.data.oldRating).toBe(30);
    expect(ratingDown.data.newRating).toBeLessThan(30);
    expect(ratingDown.data.oldLabel).toBe('Poor');
    expect(ratingDown.message).toContain('Rating changed from 30 (Poor) to');
    expect(ratingDown.dedupeKey).toContain('rating:1:30:');

    // Rating recovery from reliable service visits.
    expect(scenario.ratingItems).toHaveLength(1);
    const ratingUp = scenario.ratingItems[0];
    expect(ratingUp.id).toBe(4);
    expect(ratingUp.kind).toBe('rating');
    expect(ratingUp.title).toBe('Testville rating up');
    expect(ratingUp.severity).toBe('good');
    expect(ratingUp.data.newRating).toBe(townRatingView(state, 1).rating);
    expect(ratingUp.data.newRating as number).toBeGreaterThan(ratingDown.data.newRating as number);
    expect(ratingUp.data.newLabel).toBe(townRatingView(state, 1).labelText);
    expect(ratingUp.message).toContain('(Good).');

    // No new change means no new item.
    expect(refreshTownNews(state)).toEqual([]);
    expect(getTownNews(state).items).toHaveLength(4);
    expect(getTownNews(state).items.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    expect(getTownNews(state).snapshots['1'].buildings).toBe(2);
    expect(getTownNews(state).snapshots['1'].totalShortage).toBe(4);
    expect(getTownNews(state).snapshots['1'].rating).toBe(ratingUp.data.newRating as number);
    expect(getTownNews(state).snapshots['1'].ratingLabel).toBe(townRatingView(state, 1).label);
  });

  test('event creation deduplicates repeated keys and validates drafts', () => {
    const state = makeTownWorld();
    const draft: TownNewsDraft = {
      kind: 'shortage',
      townId: 1,
      title: 'Manual event',
      message: 'A shortage was reported.',
      dedupeKey: 'manual:shortage:1',
    };
    const first = addTownNewsItem(state, draft);
    expect(first).not.toBeNull();
    expect(first?.id).toBe(1);
    expect(first?.townName).toBe('Testville');
    expect(first?.severity).toBe('warning');
    expect(first?.day).toBe(0);
    expect(first?.tick).toBe(0);
    expect(first?.data).toEqual({});
    expect(first?.dedupeKey).toBe('manual:shortage:1');
    expect(addTownNewsItem(state, draft)).toBeNull();
    expect(getTownNews(state).items).toHaveLength(1);
    expect(getTownNews(state).dedupeKeys).toEqual(['manual:shortage:1']);

    const second = addTownNewsItem(state, {
      ...draft,
      dedupeKey: 'manual:shortage:2',
      kind: 'growth',
      title: 'Second event',
      message: 'Another event.',
      data: { z: 1, a: 'two', flag: true, empty: null },
    });
    expect(second?.id).toBe(2);
    expect(second?.severity).toBe('good');
    expect(second?.data).toEqual({ a: 'two', empty: null, flag: true, z: 1 });
    // Same dedupeKey never enters the feed twice, even from another kind/title.
    expect(addTownNewsItem(state, { ...draft, kind: 'rating', title: 'Other' })).toBeNull();
    expect(getTownNews(state).items).toHaveLength(2);
    expect(getTownNews(state).nextId).toBe(3);

    const explicit = addTownNewsItem(state, {
      kind: 'rating',
      townId: 1,
      title: 'Rating note',
      message: 'Rating note message.',
      severity: 'info',
      day: 3,
      tick: 48,
      dedupeKey: 'manual:rating:1',
    });
    expect(explicit?.id).toBe(3);
    expect(explicit?.day).toBe(3);
    expect(explicit?.tick).toBe(48);
    expect(explicit?.severity).toBe('info');

    expect(() => addTownNewsItem(state, null as never)).toThrow('draft is missing');
    expect(() => addTownNewsItem(state, { ...draft, kind: 'weather' as never })).toThrow(
      'Unknown town news kind',
    );
    expect(() => addTownNewsItem(state, { ...draft, townId: 999, dedupeKey: 'x' })).toThrow(
      'Unknown town: 999.',
    );
    expect(() => addTownNewsItem(state, { ...draft, title: '   ', dedupeKey: 'x' })).toThrow(
      'title cannot be empty',
    );
    expect(() => addTownNewsItem(state, { ...draft, message: '', dedupeKey: 'x' })).toThrow(
      'message cannot be empty',
    );
    expect(() =>
      addTownNewsItem(state, { ...draft, title: 'x'.repeat(200), dedupeKey: 'x' }),
    ).toThrow('longer than');
    expect(() => addTownNewsItem(state, { ...draft, dedupeKey: '  ' })).toThrow(
      'dedupeKey cannot be empty',
    );
    expect(() => addTownNewsItem(state, { ...draft, severity: 'bad' as never, dedupeKey: 'x' })).toThrow(
      'severity',
    );
    expect(() => addTownNewsItem(state, { ...draft, tick: -1, dedupeKey: 'x' })).toThrow(
      'tick must be a whole number',
    );
    expect(() => addTownNewsItem(state, { ...draft, day: -1, dedupeKey: 'x' })).toThrow(
      'day must be a whole number',
    );
    expect(() =>
      addTownNewsItem(state, { ...draft, data: { bad: Number.NaN }, dedupeKey: 'x' }),
    ).toThrow('number, string, boolean or null');
    expect(() =>
      addTownNewsItem(state, { ...draft, data: { bad: {} as never }, dedupeKey: 'x' }),
    ).toThrow('number, string, boolean or null');
    expect(() =>
      addTownNewsItem(state, { ...draft, data: [] as never, dedupeKey: 'x' }),
    ).toThrow('data must be an object');

    // Refresh events keep the same dedupe guarantee.
    const refreshState = makeTownWorld();
    refreshTownNews(refreshState);
    deliverToTownDemand(refreshState, 1, 'mail', 8);
    const emitted = refreshTownNews(refreshState);
    expect(emitted).toHaveLength(1);
    expect(refreshTownNews(refreshState)).toEqual([]);
    const repeated = addTownNewsItem(refreshState, {
      kind: 'growth',
      townId: 1,
      title: 'Duplicate growth',
      message: 'Duplicate.',
      dedupeKey: emitted[0].dedupeKey,
    });
    expect(repeated).toBeNull();
    expect(getTownNews(refreshState).items).toHaveLength(1);
  });

  test('news is deterministic and keeps ids and snapshots across save and load', () => {
    const runScenario = () => {
      const state = makeTownWorld();
      eventScenario(state);
      const news = getTownNews(state);
      return {
        items: news.items,
        snapshots: news.snapshots,
        dedupeKeys: news.dedupeKeys,
        nextId: news.nextId,
      };
    };
    const first = runScenario();
    const second = runScenario();
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first.items.map((item) => item.id)).toEqual([1, 2, 3, 4]);
    expect(first.dedupeKeys).toHaveLength(4);
    expect(first.nextId).toBe(5);

    const state = makeTownWorld();
    eventScenario(state);
    const before = JSON.stringify(getTownNews(state));
    const saved = saveTownNews(state);
    expect(saved.version).toBe(TOWN_NEWS_RULES.saveVersion);
    expect(validateTownNewsState(saved.news, state.towns)).toEqual([]);
    const serialized = JSON.stringify(saved);
    const parsed = JSON.parse(serialized) as ReturnType<typeof saveTownNews>;

    // Loading into the same simulation state keeps the snapshots and dedupe keys.
    delete (state as GameState & { townNews?: TownNewsState }).townNews;
    const loaded = loadTownNews(state, parsed);
    expect(JSON.stringify(loaded)).toBe(before);
    expect(JSON.stringify(getTownNews(state))).toBe(before);
    expect(refreshTownNews(state)).toEqual([]);
    expect(
      addTownNewsItem(state, {
        kind: 'growth',
        townId: 1,
        title: 'Old growth',
        message: 'Old.',
        dedupeKey: first.items[0].dedupeKey,
      }),
    ).toBeNull();

    // Loading into a fresh state (same towns) keeps the feed and still blocks duplicate keys.
    const fresh = makeTownWorld();
    loadTownNews(fresh, JSON.parse(serialized));
    expect(JSON.stringify(getTownNews(fresh))).toBe(before);
    expect(townNewsFeed(fresh).items.map((item) => item.id)).toEqual([4, 3, 2, 1]);
    expect(
      addTownNewsItem(fresh, {
        kind: 'growth',
        townId: 1,
        title: 'Old growth',
        message: 'Old.',
        dedupeKey: first.items[0].dedupeKey,
      }),
    ).toBeNull();

    expect(() => loadTownNews(state, null)).toThrow('save must be an object');
    expect(() => loadTownNews(state, { version: 2, news: createTownNewsState() })).toThrow(
      'Unsupported town news save version',
    );
    expect(() => loadTownNews(state, { version: 1, news: { version: 1 } })).toThrow(
      'Invalid town news save',
    );
  });

  test('town news state validates and resets cleanly', () => {
    expect(TOWN_NEWS_KINDS).toEqual(['growth', 'shortage', 'rating']);
    expect(TOWN_NEWS_KIND_LABELS).toEqual({
      growth: 'Growth',
      shortage: 'Shortage',
      rating: 'Rating',
    });
    expect(validateTownNewsState(createTownNewsState())).toEqual([]);
    expect(validateTownNewsState(createTownNewsState(), [])).toEqual([]);
    expect(validateTownNewsState(null)).toEqual(['Town news state must be an object.']);
    expect(validateTownNewsState({ ...createTownNewsState(), version: 2 })).toContain(
      'Town news version must be 1.',
    );
    expect(validateTownNewsState({ ...createTownNewsState(), nextId: 0 })).toContain(
      'Town news nextId must be a positive whole number.',
    );
    expect(validateTownNewsState({ ...createTownNewsState(), items: 'no' })).toContain(
      'Town news items must be a list.',
    );

    const state = makeTownWorld();
    const item = addTownNewsItem(state, {
      kind: 'growth',
      townId: 1,
      title: 'Event',
      message: 'Event message.',
      dedupeKey: 'valid:1',
    });
    expect(item?.id).toBe(1);
    expect(refreshTownNews(state)).toEqual([]);
    const news = getTownNews(state);
    expect(news.snapshots['1']).toBeDefined();
    expect(validateTownNewsState(news, state.towns)).toEqual([]);

    const duplicateId = JSON.parse(JSON.stringify(news)) as TownNewsState;
    duplicateId.items.push({ ...duplicateId.items[0], dedupeKey: 'other:1' });
    duplicateId.nextId = 3;
    expect(validateTownNewsState(duplicateId).some((error) => error.includes('id 1 is repeated'))).toBe(
      true,
    );
    const duplicateKey = JSON.parse(JSON.stringify(news)) as TownNewsState;
    duplicateKey.items.push({ ...duplicateKey.items[0], id: 2 });
    duplicateKey.nextId = 3;
    expect(
      validateTownNewsState(duplicateKey).some((error) => error.includes('dedupeKey valid:1 is repeated')),
    ).toBe(true);
    const badId = JSON.parse(JSON.stringify(news)) as TownNewsState;
    badId.items[0].id = 5;
    expect(validateTownNewsState(badId).some((error) => error.includes('below nextId'))).toBe(true);
    const unknownTown = JSON.parse(JSON.stringify(news)) as TownNewsState;
    unknownTown.items[0].townId = 99;
    unknownTown.items[0].dedupeKey = 'unknown:1';
    expect(
      validateTownNewsState(unknownTown, state.towns).some((error) =>
        error.includes('unknown town id 99'),
      ),
    ).toBe(true);
    const badSnapshot = JSON.parse(JSON.stringify(news)) as TownNewsState;
    badSnapshot.snapshots['1'].rating = 101;
    expect(
      validateTownNewsState(badSnapshot).some((error) => error.includes('rating must be a whole number')),
    ).toBe(true);
    const badSnapshotKey = JSON.parse(JSON.stringify(news)) as TownNewsState;
    badSnapshotKey.snapshots['0'] = { ...badSnapshotKey.snapshots['1'], townId: 0 };
    expect(
      validateTownNewsState(badSnapshotKey).some((error) => error.includes('key must be a positive town id')),
    ).toBe(true);
    const badDedupeList = JSON.parse(JSON.stringify(news)) as TownNewsState;
    badDedupeList.dedupeKeys.push('valid:1');
    expect(
      validateTownNewsState(badDedupeList).some((error) => error.includes('valid:1 is repeated')),
    ).toBe(true);
    const badData = JSON.parse(JSON.stringify(news)) as unknown as {
      items: Array<{ data: Record<string, unknown> }>;
      dedupeKeys: string[];
    };
    badData.items[0].data.bad = { nested: true };
    expect(validateTownNewsState(badData).some((error) => error.includes('data.bad'))).toBe(true);

    expect(getTownNews(state)).toBe(news);
    (state as GameState & { townNews?: TownNewsState }).townNews = {
      ...createTownNewsState(),
      version: 99,
    };
    const reset = getTownNews(state);
    expect(reset).toEqual(createTownNewsState());
    expect(getTownNews(state)).toBe(reset);
  });

  test('town news feed and UI panel are readable', () => {
    const state = makeTownWorld();
    eventScenario(state);

    const feed = townNewsFeed(state);
    expect(feed.total).toBe(4);
    expect(feed.counts).toEqual({ growth: 1, shortage: 1, rating: 2 });
    expect(feed.latestId).toBe(4);
    expect(feed.items.map((item) => item.id)).toEqual([4, 3, 2, 1]);
    expect(feed.items.map((item) => item.kind)).toEqual(['rating', 'rating', 'shortage', 'growth']);

    const limited = townNewsFeed(state, { limit: 2 });
    expect(limited.items.map((item) => item.id)).toEqual([4, 3]);
    expect(limited.total).toBe(4);
    expect(limited.latestId).toBe(4);
    expect(townNewsFeed(state, { limit: 0 }).items).toEqual([]);
    expect(townNewsFeed(state, { newestFirst: false }).items.map((item) => item.id)).toEqual([
      1, 2, 3, 4,
    ]);
    const ratingOnly = townNewsFeed(state, { kind: 'rating' });
    expect(ratingOnly.items.map((item) => item.id)).toEqual([4, 3]);
    expect(ratingOnly.total).toBe(2);
    expect(ratingOnly.counts).toEqual({ growth: 0, shortage: 0, rating: 2 });
    const shortages = townNewsFeed(state, { kind: 'shortage', limit: 5 });
    expect(shortages.total).toBe(1);
    expect(townNewsFeed(state, { townId: 1 }).total).toBe(4);
    expect(townNewsForTown(state, 1).map((item) => item.id)).toEqual([4, 3, 2, 1]);

    expect(() => townNewsFeed(state, { townId: 99 })).toThrow('Unknown town: 99.');
    expect(() => townNewsFeed(state, { townId: 0 })).toThrow('Town id');
    expect(() => townNewsFeed(state, { kind: 'weather' as never })).toThrow(
      'Unknown town news kind',
    );
    expect(() => townNewsFeed(state, { limit: -1 })).toThrow('limit');
    expect(() => townNewsFeed(state, null as never)).toThrow('options');

    const summary = formatTownNewsSummary(feed);
    expect(summary).toBe('4 town news items · Growth 1 · Shortage 1 · Rating 2');
    expect(formatTownNewsSummary({ ...feed, total: 1, items: [feed.items[0]], counts: { growth: 0, shortage: 0, rating: 1 } })).toBe(
      '1 town news item · Growth 0 · Shortage 0 · Rating 1',
    );
    expect(
      formatTownNewsSummary({ items: [], total: 0, counts: { growth: 0, shortage: 0, rating: 0 }, latestId: null }),
    ).toBe('No town news yet.');
    expect(townNewsKindLabel('growth')).toBe('Growth');
    expect(townNewsKindLabel('shortage')).toBe('Shortage');
    expect(townNewsKindLabel('rating')).toBe('Rating');

    const line = formatTownNewsLine(feed.items[0]);
    expect(line).toBe('Day 1 · Rating · Testville rating up — Rating changed from 6 (Poor) to 76 (Good).');
    expect(line).toContain('Day 1');
    expect(line).toContain('Rating');
    expect(line).toContain('Testville rating up');
    expect(formatTownNewsLine(feed.items[3])).toContain('Day 0 · Growth · Testville grew — Added 1 new building (2 total).');

    // Panel stores the feed even before mount and rejects invalid views.
    const panel = new TownNewsPanel();
    panel.update(feed);
    expect(panel.id).toBe('townNews');
    expect(panel.getView()).toBe(feed);
    expect(panel.getRenderCount()).toBe(1);
    expect(() => panel.update(null as never)).toThrow('needs a town news feed');
    expect(() => panel.update({ ...feed, counts: { growth: 1 } } as never)).toThrow(
      'counts are incomplete',
    );
    expect(() => panel.mount(null as never)).toThrow('needs a root element');

    // Mount with a small fake DOM and check the readable rows.
    const fakeDocument = {
      createElement: (tag: string) => new FakeElement(tag.toUpperCase()),
    };
    const previousDocument = (globalThis as { document?: unknown }).document;
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: fakeDocument,
    });
    try {
      const root = new FakeElement('DIV');
      panel.mount(root as unknown as HTMLElement);
      panel.update(feed);
      expect(root.children).toHaveLength(3);
      expect(root.children[0].className).toBe('town-news-heading');
      expect(root.children[0].textContent).toBe('Town news');
      expect(root.children[1].className).toBe('town-news-summary');
      expect(root.children[1].textContent).toBe(summary);
      const list = root.children[2];
      expect(list.className).toBe('town-news-list');
      expect(list.children).toHaveLength(4);
      expect(list.children[0].className).toContain('kind-rating');
      expect(list.children[0].className).toContain('severity-good');
      expect(list.children[0].dataset.townId).toBe('1');
      expect(list.children[0].dataset.newsId).toBe('4');
      expect(list.children[0].dataset.kind).toBe('rating');
      expect(list.children[0].children[0].textContent).toBe('Testville rating up (Rating)');
      expect(list.children[0].children[1].textContent).toBe(line);
      expect(list.children[2].dataset.kind).toBe('shortage');
      expect(list.children[3].dataset.kind).toBe('growth');
      expect(list.children[3].children[1].textContent).toContain('Added 1 new building');

      // The same feed does not rebuild the DOM twice.
      const listBefore = root.children[2];
      panel.update(feed);
      expect(root.children[2]).toBe(listBefore);

      const empty: TownNewsFeed = {
        items: [],
        total: 0,
        counts: { growth: 0, shortage: 0, rating: 0 },
        latestId: null,
      };
      panel.update(empty);
      expect(root.children[1].textContent).toBe('No town news yet.');
      expect(root.children[2].children).toHaveLength(1);
      expect(root.children[2].children[0].textContent).toBe('No town news yet.');

      panel.unmount();
      expect(root.children).toHaveLength(0);
    } finally {
      if (previousDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        Object.defineProperty(globalThis, 'document', {
          configurable: true,
          value: previousDocument,
        });
      }
    }
  });

  test('news modules are plain TypeScript and data-driven', () => {
    for (const file of ['src/sim/towns/news.ts', 'src/ui/panels/news.ts']) {
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('Plain TypeScript');
      expect(text).not.toContain("from 'three'");
    }
    const state = makeTownWorld();
    expect(getTownNews(state)).toEqual(createTownNewsState());
    expect(gameTick(state)).toBe(0);
    expect(JSON.parse(JSON.stringify(getTownNews(state)))).toEqual(createTownNewsState());
  });
});
