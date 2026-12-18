// Town news and events (TWN-007). Plain TypeScript, no Three.js. All results are plain JSON.
//
// The news feed records what changes in each town:
// - growth: a town adds one or more buildings through TWN-001 growth;
// - shortage: cumulative unmet demand from TWN-003 town demand increases;
// - rating: the TWN-005 local rating changes.
//
// refreshTownNews(state) compares each town with the last saved snapshot. The first call
// stores a baseline and emits nothing, so old history does not become news. Later calls
// emit one item per detected change in a deterministic order (towns by id, then growth,
// shortage and rating) with ids from a plain counter. Calling refresh again with no change
// emits nothing. Every item has a dedupeKey; addTownNewsItem ignores a repeated key, so
// the same event can never enter the feed twice.
//
// The feed lives in the optional extra root field `townNews` on GameState:
//   { version: 1, nextId, items: [...], snapshots: { [townId]: {...} }, dedupeKeys: [...] }
// The v9 save validator keeps extra root fields, so JSON saves and saveGame/loadGame
// round-trip the feed, snapshots and dedupe keys. saveTownNews/loadTownNews also provide a
// versioned save block like the other town modules.

import { TICKS_PER_DAY } from '../cargo/recipes';
import type { GameState, TownState } from '../types';
import { getTownDemandProgress, townDemandTotals } from './demand';
import { getTownGrowthProgress } from './growth';
import {
  TOWN_RATING_LABELS,
  gameTick,
  townRatingView,
  type TownRatingLabel,
} from './rating';

export const TOWN_NEWS_KINDS = ['growth', 'shortage', 'rating'] as const;
export type TownNewsKind = (typeof TOWN_NEWS_KINDS)[number];

export const TOWN_NEWS_SEVERITIES = ['info', 'warning', 'good'] as const;
export type TownNewsSeverity = (typeof TOWN_NEWS_SEVERITIES)[number];

export type TownNewsDataValue = number | string | boolean | null;

export const TOWN_NEWS_RULES = Object.freeze({
  saveVersion: 1,
  maxItems: 200,
  defaultFeedLimit: 20,
  maxTitleLength: 160,
  maxMessageLength: 400,
  maxDedupeKeyLength: 240,
  maxDedupeKeys: 1000,
});

export const TOWN_NEWS_KIND_LABELS: Readonly<Record<TownNewsKind, string>> = {
  growth: 'Growth',
  shortage: 'Shortage',
  rating: 'Rating',
};

export interface TownNewsItem {
  /** Sequential id from TownNewsState.nextId. */
  id: number;
  kind: TownNewsKind;
  townId: number;
  townName: string;
  /** Game day when the item was recorded. */
  day: number;
  /** Game tick when the item was recorded. */
  tick: number;
  title: string;
  message: string;
  severity: TownNewsSeverity;
  /** Stable key used to ignore duplicate items. */
  dedupeKey: string;
  /** Plain JSON details for the UI. */
  data: Record<string, TownNewsDataValue>;
}

export interface TownNewsDraft {
  kind: TownNewsKind;
  townId: number;
  title: string;
  message: string;
  severity?: TownNewsSeverity;
  day?: number;
  tick?: number;
  dedupeKey: string;
  data?: Record<string, TownNewsDataValue>;
}

export interface TownNewsSnapshot {
  townId: number;
  buildings: number;
  buildingsAdded: number;
  totalShortage: number;
  settledDays: number;
  lastDayShortage: number;
  rating: number;
  ratingLabel: TownRatingLabel;
  gameDay: number;
  tick: number;
}

export interface TownNewsState {
  version: number;
  nextId: number;
  items: TownNewsItem[];
  /** Keyed by town id as a string so the state is plain JSON. */
  snapshots: Record<string, TownNewsSnapshot>;
  dedupeKeys: string[];
}

export interface TownNewsSave {
  version: number;
  news: TownNewsState;
}

export type GameStateWithTownNews = GameState & { townNews?: TownNewsState };

export interface TownNewsRefreshOptions {
  /** Override the reference tick. Default: current game tick. */
  tick?: number;
}

export interface TownNewsFeedOptions {
  townId?: number;
  kind?: TownNewsKind;
  /** Maximum items in the feed. Default 20. */
  limit?: number;
  /** Newest first by default. */
  newestFirst?: boolean;
}

export interface TownNewsFeed {
  items: TownNewsItem[];
  total: number;
  counts: Record<TownNewsKind, number>;
  latestId: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return isNonNegativeInt(value) && value >= 1;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneItem(item: TownNewsItem): TownNewsItem {
  return { ...item, data: { ...item.data } };
}

function isNewsKind(value: unknown): value is TownNewsKind {
  return typeof value === 'string' && (TOWN_NEWS_KINDS as readonly string[]).includes(value);
}

function isNewsSeverity(value: unknown): value is TownNewsSeverity {
  return (
    typeof value === 'string' && (TOWN_NEWS_SEVERITIES as readonly string[]).includes(value)
  );
}

function isRatingLabel(value: unknown): value is TownRatingLabel {
  return (
    typeof value === 'string' &&
    (Object.keys(TOWN_RATING_LABELS) as readonly string[]).includes(value)
  );
}

function isDataValue(value: unknown): value is TownNewsDataValue {
  if (value === null) return true;
  if (typeof value === 'boolean' || typeof value === 'string') return true;
  return typeof value === 'number' && Number.isFinite(value);
}

function cleanData(raw: unknown): Record<string, TownNewsDataValue> {
  if (raw === undefined) return {};
  if (!isRecord(raw)) throw new Error('Town news data must be an object.');
  const data: Record<string, TownNewsDataValue> = {};
  for (const key of Object.keys(raw).sort()) {
    const value = raw[key];
    if (!isDataValue(value)) {
      throw new Error(`Town news data ${key} must be a number, string, boolean or null.`);
    }
    data[key] = value;
  }
  return data;
}

function requireTown(state: GameState, townId: number): TownState {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town news needs a game state with towns.');
  }
  if (!isPositiveInt(townId)) throw new Error('Town id must be a positive integer.');
  const town = state.towns.find((item) => item.id === townId);
  if (!town) throw new Error(`Unknown town: ${townId}.`);
  return town;
}

function defaultSeverity(kind: TownNewsKind): TownNewsSeverity {
  if (kind === 'growth') return 'good';
  if (kind === 'shortage') return 'warning';
  return 'info';
}

function assertText(value: unknown, where: string, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(`${where} must be a string.`);
  const text = value.trim();
  if (text.length === 0) throw new Error(`${where} cannot be empty.`);
  if (text.length > maxLength) throw new Error(`${where} is longer than ${maxLength} characters.`);
  return text;
}

/** Fresh news state with no items and no snapshots. */
export function createTownNewsState(): TownNewsState {
  return {
    version: TOWN_NEWS_RULES.saveVersion,
    nextId: 1,
    items: [],
    snapshots: {},
    dedupeKeys: [],
  };
}

// --- Save validation and helpers ---

function validateItem(raw: unknown, index: number, errors: string[]): void {
  const where = `Town news item ${index}`;
  if (!isRecord(raw)) {
    errors.push(`${where} must be an object.`);
    return;
  }
  if (!isPositiveInt(raw.id)) errors.push(`${where}: id must be a positive whole number.`);
  if (!isNewsKind(raw.kind)) errors.push(`${where}: unknown kind ${String(raw.kind)}.`);
  if (!isPositiveInt(raw.townId)) {
    errors.push(`${where}: townId must be a positive whole number.`);
  }
  if (typeof raw.townName !== 'string' || raw.townName.trim().length === 0) {
    errors.push(`${where}: townName must be a non-empty string.`);
  }
  if (!isNonNegativeInt(raw.day)) errors.push(`${where}: day must be a whole number that is zero or more.`);
  if (!isNonNegativeInt(raw.tick)) errors.push(`${where}: tick must be a whole number that is zero or more.`);
  if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
    errors.push(`${where}: title must be a non-empty string.`);
  } else if (raw.title.length > TOWN_NEWS_RULES.maxTitleLength) {
    errors.push(`${where}: title is too long.`);
  }
  if (typeof raw.message !== 'string' || raw.message.trim().length === 0) {
    errors.push(`${where}: message must be a non-empty string.`);
  } else if (raw.message.length > TOWN_NEWS_RULES.maxMessageLength) {
    errors.push(`${where}: message is too long.`);
  }
  if (!isNewsSeverity(raw.severity)) {
    errors.push(`${where}: unknown severity ${String(raw.severity)}.`);
  }
  if (typeof raw.dedupeKey !== 'string' || raw.dedupeKey.trim().length === 0) {
    errors.push(`${where}: dedupeKey must be a non-empty string.`);
  } else if (raw.dedupeKey.length > TOWN_NEWS_RULES.maxDedupeKeyLength) {
    errors.push(`${where}: dedupeKey is too long.`);
  }
  if (!isRecord(raw.data)) {
    errors.push(`${where}: data must be an object.`);
  } else {
    for (const [key, value] of Object.entries(raw.data)) {
      if (!isDataValue(value)) {
        errors.push(`${where}: data.${key} must be a number, string, boolean or null.`);
      }
    }
  }
}

function validateSnapshot(
  key: string,
  raw: unknown,
  knownTownIds: Set<number> | null,
  errors: string[],
): void {
  const where = `Town news snapshot ${key}`;
  if (!/^[1-9]\d*$/.test(key)) {
    errors.push(`${where}: key must be a positive town id.`);
    return;
  }
  const townId = Number(key);
  if (knownTownIds && !knownTownIds.has(townId)) {
    errors.push(`${where}: unknown town id ${townId}.`);
  }
  if (!isRecord(raw)) {
    errors.push(`${where}: must be an object.`);
    return;
  }
  if (raw.townId !== townId) errors.push(`${where}: townId must match the key.`);
  for (const field of [
    'buildings',
    'buildingsAdded',
    'totalShortage',
    'settledDays',
    'lastDayShortage',
    'gameDay',
    'tick',
  ] as const) {
    if (!isNonNegativeInt(raw[field])) {
      errors.push(`${where}: ${field} must be a whole number that is zero or more.`);
    }
  }
  if (!isNonNegativeInt(raw.rating) || raw.rating > 100) {
    errors.push(`${where}: rating must be a whole number from 0 to 100.`);
  }
  if (!isRatingLabel(raw.ratingLabel)) {
    errors.push(`${where}: unknown ratingLabel ${String(raw.ratingLabel)}.`);
  }
}

/** Validate town news state. Returns one message per problem, or an empty list when valid. */
export function validateTownNewsState(
  raw: unknown,
  towns?: readonly TownState[],
): string[] {
  const errors: string[] = [];
  if (!isRecord(raw)) return ['Town news state must be an object.'];
  if (raw.version !== TOWN_NEWS_RULES.saveVersion) {
    errors.push(`Town news version must be ${TOWN_NEWS_RULES.saveVersion}.`);
  }
  if (!isPositiveInt(raw.nextId)) {
    errors.push('Town news nextId must be a positive whole number.');
  }
  const knownTownIds = towns ? new Set(towns.map((town) => town.id)) : null;
  const ids = new Set<number>();
  const dedupeKeys = new Set<string>();
  if (!Array.isArray(raw.items)) {
    errors.push('Town news items must be a list.');
  } else {
    raw.items.forEach((item, index) => {
      validateItem(item, index, errors);
      if (!isRecord(item)) return;
      if (isPositiveInt(item.id)) {
        if (ids.has(item.id)) errors.push(`Town news item ${index}: id ${item.id} is repeated.`);
        ids.add(item.id);
        if (isPositiveInt(raw.nextId) && item.id >= raw.nextId) {
          errors.push(`Town news item ${index}: id ${item.id} must be below nextId ${raw.nextId}.`);
        }
      }
      if (isPositiveInt(item.townId) && knownTownIds && !knownTownIds.has(item.townId)) {
        errors.push(`Town news item ${index}: unknown town id ${item.townId}.`);
      }
      if (typeof item.dedupeKey === 'string' && item.dedupeKey.length > 0) {
        if (dedupeKeys.has(item.dedupeKey)) {
          errors.push(`Town news item ${index}: dedupeKey ${item.dedupeKey} is repeated.`);
        }
        dedupeKeys.add(item.dedupeKey);
      }
    });
    if (raw.items.length > TOWN_NEWS_RULES.maxItems) {
      errors.push(`Town news items cannot have more than ${TOWN_NEWS_RULES.maxItems} entries.`);
    }
  }
  if (!isRecord(raw.snapshots)) {
    errors.push('Town news snapshots must be an object.');
  } else {
    for (const [key, value] of Object.entries(raw.snapshots)) {
      validateSnapshot(key, value, knownTownIds, errors);
    }
  }
  if (!Array.isArray(raw.dedupeKeys)) {
    errors.push('Town news dedupeKeys must be a list.');
  } else {
    const seen = new Set<string>();
    raw.dedupeKeys.forEach((key, index) => {
      if (typeof key !== 'string' || key.trim().length === 0) {
        errors.push(`Town news dedupe key ${index} must be a non-empty string.`);
      } else if (seen.has(key)) {
        errors.push(`Town news dedupe key ${index}: ${key} is repeated.`);
      } else {
        seen.add(key);
      }
    });
  }
  return errors;
}

/** Read the news state on a game state, creating an empty one when missing or invalid. */
export function getTownNews(state: GameState): TownNewsState {
  if (!isRecord(state)) throw new Error('Town news needs a game state.');
  const holder = state as GameStateWithTownNews;
  if (holder.townNews !== undefined) {
    const errors = validateTownNewsState(holder.townNews);
    if (errors.length === 0) return holder.townNews;
  }
  const fresh = createTownNewsState();
  holder.townNews = fresh;
  return fresh;
}

/** Versioned plain JSON save of the news state. */
export function saveTownNews(state: GameState): TownNewsSave {
  const news = getTownNews(state);
  const errors = validateTownNewsState(news, state.towns);
  if (errors.length > 0) throw new Error(`Cannot save town news: ${errors.join(' ')}`);
  return {
    version: TOWN_NEWS_RULES.saveVersion,
    news: clonePlain(news),
  };
}

/** Load a versioned news save onto a game state. Throws on bad saves. */
export function loadTownNews(state: GameState, raw: unknown): TownNewsState {
  if (!isRecord(raw)) throw new Error('Town news save must be an object.');
  if (raw.version !== TOWN_NEWS_RULES.saveVersion) {
    throw new Error(`Unsupported town news save version: ${String(raw.version)}.`);
  }
  const errors = validateTownNewsState(raw.news, state.towns);
  if (errors.length > 0) throw new Error(`Invalid town news save: ${errors.join(' ')}`);
  const news = clonePlain(raw.news as TownNewsState);
  (state as GameStateWithTownNews).townNews = news;
  return news;
}

// --- News items ---

/**
 * Add one news item. Returns null when its dedupeKey is already stored, so repeated
 * events never create duplicate items. Ids are sequential from nextId.
 */
export function addTownNewsItem(state: GameState, draft: TownNewsDraft): TownNewsItem | null {
  if (!isRecord(draft)) throw new Error('Town news draft is missing.');
  const town = requireTown(state, draft.townId);
  if (!isNewsKind(draft.kind)) throw new Error(`Unknown town news kind: ${String(draft.kind)}.`);
  const title = assertText(draft.title, 'Town news title', TOWN_NEWS_RULES.maxTitleLength);
  const message = assertText(draft.message, 'Town news message', TOWN_NEWS_RULES.maxMessageLength);
  const dedupeKey = assertText(
    draft.dedupeKey,
    'Town news dedupeKey',
    TOWN_NEWS_RULES.maxDedupeKeyLength,
  );
  const severity = draft.severity === undefined ? defaultSeverity(draft.kind) : draft.severity;
  if (!isNewsSeverity(severity)) {
    throw new Error(`Unknown town news severity: ${String(severity)}.`);
  }
  const tick = draft.tick === undefined ? gameTick(state) : draft.tick;
  if (!isNonNegativeInt(tick)) {
    throw new Error('Town news tick must be a whole number that is zero or more.');
  }
  const day =
    draft.day === undefined
      ? isNonNegativeInt(state.day) && draft.tick === undefined
        ? state.day
        : Math.floor(tick / TICKS_PER_DAY)
      : draft.day;
  if (!isNonNegativeInt(day)) {
    throw new Error('Town news day must be a whole number that is zero or more.');
  }
  const data = cleanData(draft.data);

  const news = getTownNews(state);
  if (news.dedupeKeys.includes(dedupeKey)) return null;
  const item: TownNewsItem = {
    id: news.nextId,
    kind: draft.kind,
    townId: town.id,
    townName: town.name,
    day,
    tick,
    title,
    message,
    severity,
    dedupeKey,
    data,
  };
  news.nextId += 1;
  news.items.push(item);
  if (news.items.length > TOWN_NEWS_RULES.maxItems) {
    news.items.splice(0, news.items.length - TOWN_NEWS_RULES.maxItems);
  }
  news.dedupeKeys.push(dedupeKey);
  if (news.dedupeKeys.length > TOWN_NEWS_RULES.maxDedupeKeys) {
    news.dedupeKeys.splice(0, news.dedupeKeys.length - TOWN_NEWS_RULES.maxDedupeKeys);
  }
  return cloneItem(item);
}

function buildSnapshot(state: GameState, town: TownState, tick: number): TownNewsSnapshot {
  const growth = getTownGrowthProgress(state, town.id);
  const demand = townDemandTotals(state, town.id);
  const progress = getTownDemandProgress(state, town.id);
  const rating = townRatingView(state, town.id, tick);
  return {
    townId: town.id,
    buildings: town.buildings.length,
    buildingsAdded: growth.buildingsAdded,
    totalShortage: demand.totalShortage,
    settledDays: demand.settledDays,
    lastDayShortage: progress.lastDayShortage,
    rating: rating.rating,
    ratingLabel: rating.label,
    gameDay: Math.floor(tick / TICKS_PER_DAY),
    tick,
  };
}

/**
 * Detect town growth, shortages and rating changes since the last snapshot and add news
 * items for them. The first call for a town stores a baseline and emits nothing. Items
 * are emitted in deterministic order: towns by id, then growth, shortage and rating.
 */
export function refreshTownNews(
  state: GameState,
  options: TownNewsRefreshOptions = {},
): TownNewsItem[] {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town news needs a game state with towns.');
  }
  if (!isRecord(options)) throw new Error('Town news refresh options must be an object.');
  const tick = options.tick === undefined ? gameTick(state) : options.tick;
  if (!isNonNegativeInt(tick)) {
    throw new Error('Town news tick must be a whole number that is zero or more.');
  }
  const news = getTownNews(state);
  const towns = [...state.towns].sort((a, b) => a.id - b.id);
  const emitted: TownNewsItem[] = [];
  const emit = (draft: TownNewsDraft): void => {
    const item = addTownNewsItem(state, draft);
    if (item) emitted.push(item);
  };

  for (const town of towns) {
    const current = buildSnapshot(state, town, tick);
    const key = String(town.id);
    const previous = news.snapshots[key];
    if (previous) {
      // 1. Growth: one or more new buildings.
      const added = Math.max(
        current.buildingsAdded - previous.buildingsAdded,
        current.buildings - previous.buildings,
      );
      if (added > 0) {
        emit({
          kind: 'growth',
          townId: town.id,
          day: current.gameDay,
          tick,
          title: `${town.name} grew`,
          message: `Added ${added} new ${added === 1 ? 'building' : 'buildings'} (${current.buildings} total).`,
          severity: 'good',
          dedupeKey: `growth:${town.id}:${current.buildingsAdded}:${current.buildings}`,
          data: { buildingsAdded: added, totalBuildings: current.buildings },
        });
      }

      // 2. Shortage: cumulative unmet demand grew.
      const shortageDelta = current.totalShortage - previous.totalShortage;
      if (shortageDelta > 0) {
        emit({
          kind: 'shortage',
          townId: town.id,
          day: current.gameDay,
          tick,
          title: `${town.name} shortage`,
          message: `Shortage of ${shortageDelta} demand ${shortageDelta === 1 ? 'unit' : 'units'} (${current.totalShortage} total).`,
          severity: 'warning',
          dedupeKey: `shortage:${town.id}:${current.settledDays}:${current.totalShortage}`,
          data: { shortageDelta, totalShortage: current.totalShortage },
        });
      }

      // 3. Rating: the local rating value changed.
      if (current.rating !== previous.rating) {
        const up = current.rating > previous.rating;
        emit({
          kind: 'rating',
          townId: town.id,
          day: current.gameDay,
          tick,
          title: `${town.name} rating ${up ? 'up' : 'down'}`,
          message: `Rating changed from ${previous.rating} (${TOWN_RATING_LABELS[previous.ratingLabel]}) to ${current.rating} (${TOWN_RATING_LABELS[current.ratingLabel]}).`,
          severity: up ? 'good' : 'warning',
          dedupeKey: `rating:${town.id}:${previous.rating}:${current.rating}:${tick}:${current.settledDays}:${current.buildings}`,
          data: {
            oldRating: previous.rating,
            newRating: current.rating,
            oldLabel: TOWN_RATING_LABELS[previous.ratingLabel],
            newLabel: TOWN_RATING_LABELS[current.ratingLabel],
          },
        });
      }
    }
    news.snapshots[key] = current;
  }
  return emitted;
}

// --- Feed and UI data ---

/** Plain feed of news items for the UI, newest first by default. All items are copies. */
export function townNewsFeed(state: GameState, options: TownNewsFeedOptions = {}): TownNewsFeed {
  if (!isRecord(state) || !Array.isArray(state.towns)) {
    throw new Error('Town news needs a game state with towns.');
  }
  if (!isRecord(options)) throw new Error('Town news feed options must be an object.');
  if (options.townId !== undefined) {
    if (!isPositiveInt(options.townId)) throw new Error('Town id must be a positive integer.');
    requireTown(state, options.townId);
  }
  if (options.kind !== undefined && !isNewsKind(options.kind)) {
    throw new Error(`Unknown town news kind: ${String(options.kind)}.`);
  }
  const limit =
    options.limit === undefined ? TOWN_NEWS_RULES.defaultFeedLimit : options.limit;
  if (!isNonNegativeInt(limit)) {
    throw new Error('Town news feed limit must be a whole number that is zero or more.');
  }
  const newestFirst = options.newestFirst !== false;
  const news = getTownNews(state);
  const counts: Record<TownNewsKind, number> = { growth: 0, shortage: 0, rating: 0 };
  const matching: TownNewsItem[] = [];
  for (const item of news.items) {
    if (options.townId !== undefined && item.townId !== options.townId) continue;
    if (options.kind !== undefined && item.kind !== options.kind) continue;
    counts[item.kind] += 1;
    matching.push(item);
  }
  matching.sort((a, b) => (newestFirst ? b.id - a.id : a.id - b.id));
  const items = matching.slice(0, limit).map(cloneItem);
  const latestId = matching.length > 0 ? matching.reduce((max, item) => Math.max(max, item.id), 0) : null;
  return { items, total: matching.length, counts, latestId };
}

/** Every news item for one town, newest first. */
export function townNewsForTown(state: GameState, townId: number): TownNewsItem[] {
  return townNewsFeed(state, {
    townId,
    limit: TOWN_NEWS_RULES.maxItems,
  }).items;
}
