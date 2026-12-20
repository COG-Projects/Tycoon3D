import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { createSimContext } from '../../src/sim/core/state';
import { bulldoze, buildStation, checkStation, removeRoadLine } from '../../src/sim/core/systems';
import {
  TOWN_AUTHORITY_ACTIONS,
  TOWN_AUTHORITY_RULES,
  createTownAuthorityProgress,
  createTownAuthorityState,
  fundTownBuildings,
  getAuthorityRating,
  getTownAuthority,
  getTownAuthorityProgress,
  isFundBuildingsActive,
  loadTownAuthority,
  plantTrees,
  recordTownAction,
  recordTownActionInArea,
  saveTownAuthority,
  stationAuthorityGate,
  townAuthorityInfluenceRadius,
  townAuthorityView,
  validateTownAuthorityState,
} from '../../src/sim/towns/authority';
import { getTownNews, townNewsForTown } from '../../src/sim/towns/news';
import {
  deliverToRatedTown,
  townRatingGrowthPointsPerBuilding,
  townRatingView,
} from '../../src/sim/towns/rating';
import type { GameState, TileCoord, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 15;
const CENTER: TileCoord = { x: 7, y: 7 };
// Outside a village influence area (radius 3 + slack 2 = 5; distance is about 9.9).
const OUTSIDE: TileCoord = { x: 14, y: 14 };

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTown(id = 1, tile = CENTER): TownState {
  return {
    id,
    name: 'Testville',
    kind: 'village',
    tile: { ...tile },
    buildings: [makeBuilding(tile)],
  };
}

function makeWorld(towns: TownState[]): GameState {
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads: new Array<boolean>(SIZE * SIZE).fill(false),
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

function setRoad(state: GameState, tile: TileCoord): void {
  state.roads![tile.y * state.mapSize + tile.x] = true;
}

function tilesInArea(state: GameState, town: TownState): TileCoord[] {
  const radius = townAuthorityInfluenceRadius(town);
  const out: TileCoord[] = [];
  for (let y = 0; y < state.mapSize; y++) {
    for (let x = 0; x < state.mapSize; x++) {
      const dx = x - town.tile.x;
      const dy = y - town.tile.y;
      if (dx * dx + dy * dy <= radius * radius) out.push({ x, y });
    }
  }
  return out;
}

describe('TWN-012 local authority rating, gate and actions', () => {
  test('rating starts at 500 and actions lower or raise it deterministically', () => {
    const state = makeWorld([makeTown()]);
    expect(TOWN_AUTHORITY_ACTIONS).toEqual([
      'bulldoze-road',
      'bulldoze-building',
      'plant-trees',
      'station-active',
    ]);
    expect(getTownAuthority(state)).toEqual(createTownAuthorityState());
    expect(getTownAuthorityProgress(state, 1)).toEqual({
      townId: 1,
      authorityRating: 500,
      fundBuildingsDays: 0,
      lastDay: 0,
      treePlantings: 0,
    });
    expect(getAuthorityRating(state, 1)).toBe(500);

    // Road bulldozing lowers rating by 18, building bulldozing by 50.
    expect(recordTownAction(state, 1, 'bulldoze-road')).toBe(482);
    expect(recordTownAction(state, 1, 'bulldoze-building')).toBe(432);
    expect(recordTownAction(state, 1, 'station-active')).toBe(444);

    // Planting trees raises rating by 7 and counts the planting.
    expect(recordTownAction(state, 1, 'plant-trees')).toBe(451);
    expect(getTownAuthorityProgress(state, 1).treePlantings).toBe(1);

    // Rating clamps at -1000 and +1000.
    for (let i = 0; i < 200; i++) recordTownAction(state, 1, 'bulldoze-building');
    expect(getAuthorityRating(state, 1)).toBe(TOWN_AUTHORITY_RULES.minRating);
    for (let i = 0; i < 300; i++) recordTownAction(state, 1, 'plant-trees');
    expect(getAuthorityRating(state, 1)).toBe(TOWN_AUTHORITY_RULES.maxRating);

    expect(townAuthorityView(state, 1)).toEqual({
      townId: 1,
      name: 'Testville',
      authorityRating: 1000,
      stationGateRating: -200,
      canBuildStation: true,
      fundBuildingsDays: 0,
      fundBuildingsActive: false,
      treePlantings: 301,
      influenceRadius: 5,
      monthlyRecovery: 5,
    });
    expect(() =>
      recordTownAction(state, 1, 'sing' as unknown as (typeof TOWN_AUTHORITY_ACTIONS)[number]),
    ).toThrow('Unknown town authority action');
    expect(() => getAuthorityRating(state, 999)).toThrow('Unknown town');
  });

  test('bulldozing in a town lowers authority through the live systems, outside does not', () => {
    const state = makeWorld([makeTown()]);
    const ctx = createSimContext(state);

    // Road inside the town influence area.
    setRoad(state, { x: 9, y: 7 });
    expect(bulldoze(ctx, 9, 7).ok).toBe(true);
    expect(getAuthorityRating(state, 1)).toBe(482);

    // Depot and station inside the town influence area (building penalty -50 each).
    state.depots.push({ id: 201, tile: { x: 8, y: 7 }, orientation: 0 });
    expect(bulldoze(ctx, 8, 7).ok).toBe(true);
    expect(getAuthorityRating(state, 1)).toBe(432);
    state.stations.push({
      id: 202,
      tile: { x: 6, y: 7 },
      orientation: 0,
      industryId: null,
      waiting: 0,
    });
    expect(bulldoze(ctx, 6, 7).ok).toBe(true);
    expect(getAuthorityRating(state, 1)).toBe(382);

    // Road line removal charges each removed tile inside the town.
    setRoad(state, { x: 8, y: 8 });
    setRoad(state, { x: 9, y: 8 });
    expect(removeRoadLine(ctx, { x: 8, y: 8 }, { x: 9, y: 8 }).ok).toBe(true);
    expect(getAuthorityRating(state, 1)).toBe(346);

    // Bulldozing a road outside the town leaves authority unchanged.
    setRoad(state, OUTSIDE);
    expect(bulldoze(ctx, OUTSIDE.x, OUTSIDE.y).ok).toBe(true);
    expect(getAuthorityRating(state, 1)).toBe(346);

    // Affected town ids are reported for tiles in the area only.
    setRoad(state, { x: 7, y: 8 });
    expect(recordTownActionInArea(state, { x: 7, y: 8 }, 'bulldoze-road')).toEqual([1]);
    expect(recordTownActionInArea(state, OUTSIDE, 'bulldoze-road')).toEqual([]);
  });

  test('buildStation is refused below -200 with a clear error and allowed at -200', () => {
    const state = makeWorld([makeTown()]);
    const ctx = createSimContext(state);
    const progress = getTownAuthorityProgress(state, 1);

    // Lower the rating to -220: inside the village area a new truck stop is refused.
    for (let i = 0; i < 40; i++) recordTownAction(state, 1, 'bulldoze-road');
    expect(getAuthorityRating(state, 1)).toBe(-220);
    const blocked = checkStation(ctx, 9, 7);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('Testville local authority');
    expect(blocked.error).toContain('-200');
    const moneyBefore = state.money;
    const built = buildStation(ctx, 9, 7);
    expect(built.ok).toBe(false);
    expect(built.error).toContain('local authority');
    expect(state.stations).toEqual([]);
    expect(state.money).toBe(moneyBefore);
    expect(stationAuthorityGate(state, { x: 9, y: 7 }).ok).toBe(false);
    expect(townAuthorityView(state, 1).canBuildStation).toBe(false);

    // Exactly -200 is allowed.
    progress.authorityRating = TOWN_AUTHORITY_RULES.stationGateRating;
    expect(stationAuthorityGate(state, { x: 9, y: 7 }).ok).toBe(true);
    const atLimit = buildStation(ctx, 9, 7);
    expect(atLimit.ok).toBe(true);
    expect(state.stations.length).toBe(1);
    expect(state.money).toBe(moneyBefore - COSTS.stationBuild);

    // One point lower refuses again.
    progress.authorityRating = TOWN_AUTHORITY_RULES.stationGateRating - 1;
    expect(buildStation(ctx, 9, 8).ok).toBe(false);

    // The gate only applies inside the town influence area.
    expect(checkStation(ctx, OUTSIDE.x, OUTSIDE.y).ok).toBe(true);
    expect(buildStation(ctx, OUTSIDE.x, OUTSIDE.y).ok).toBe(true);
    expect(state.stations.length).toBe(2);
  });

  test('fundTownBuildings costs money and halves the growth threshold for 90 days', () => {
    const state = makeWorld([makeTown()]);
    expect(townRatingView(state, 1).growthPointsPerBuilding).toBe(9);
    const moneyBefore = state.money;

    const funded = fundTownBuildings(state, 1);
    expect(funded.ok).toBe(true);
    expect(funded.cost).toBe(COSTS.fundTownBuildings);
    expect(funded.fundBuildingsDays).toBe(90);
    expect(state.money).toBe(moneyBefore - COSTS.fundTownBuildings);
    const progress = getTownAuthorityProgress(state, 1);
    expect(progress.fundBuildingsDays).toBe(90);
    expect(isFundBuildingsActive(state, 1)).toBe(true);

    // Expense is booked in the ledger.
    const entry = state.ledger[state.ledger.length - 1];
    expect(entry.category).toBe('other_expense');
    expect(entry.amount).toBe(-COSTS.fundTownBuildings);
    expect(entry.refId).toBe(1);
    expect(entry.note).toContain('Funded town buildings');

    // Growth threshold is halved: 8 / 0.9 / 2 = 4.44 -> 4 instead of 9.
    expect(townRatingView(state, 1).growthPointsPerBuilding).toBe(4);
    expect(townRatingGrowthPointsPerBuilding(state, 1)).toBe(4);

    // Growth runs faster: 4 bread units add a building while funded, but not unfunded.
    const unfundedState = makeWorld([makeTown()]);
    expect(deliverToRatedTown(unfundedState, 1, 'bread', 4).growth.buildingsAdded).toEqual([]);
    const fundedGrowth = deliverToRatedTown(state, 1, 'bread', 4);
    expect(fundedGrowth.growthThreshold).toBeLessThan(
      townRatingGrowthPointsPerBuilding(unfundedState, 1),
    );
    expect(fundedGrowth.growth.buildingsAdded.length).toBe(1);

    // Funded for 90 days: active at day 89, expired at day 90.
    state.day = 89;
    expect(getTownAuthorityProgress(state, 1).fundBuildingsDays).toBe(1);
    expect(isFundBuildingsActive(state, 1)).toBe(true);
    state.day = 90;
    expect(getTownAuthorityProgress(state, 1).fundBuildingsDays).toBe(0);
    expect(isFundBuildingsActive(state, 1)).toBe(false);
    expect(townRatingView(state, 1).growthPointsPerBuilding).toBeGreaterThan(4);

    // Not enough money: no charge, no funded days, no ledger line.
    const poor = makeWorld([makeTown()]);
    poor.money = COSTS.fundTownBuildings - 1;
    const ledgerBefore = poor.ledger.length;
    const failed = fundTownBuildings(poor, 1);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('Not enough money');
    expect(poor.money).toBe(COSTS.fundTownBuildings - 1);
    expect(getTownAuthorityProgress(poor, 1).fundBuildingsDays).toBe(0);
    expect(poor.ledger.length).toBe(ledgerBefore);
  });

  test('plantTrees costs money, raises authority and adds a town news item', () => {
    const state = makeWorld([makeTown()]);
    const moneyBefore = state.money;

    const first = plantTrees(state, 1);
    expect(first.ok).toBe(true);
    expect(first.cost).toBe(COSTS.plantTrees);
    expect(first.authorityRating).toBe(507);
    expect(getAuthorityRating(state, 1)).toBe(507);
    expect(state.money).toBe(moneyBefore - COSTS.plantTrees);
    expect(state.ledger[state.ledger.length - 1].amount).toBe(-COSTS.plantTrees);

    const news = townNewsForTown(state, 1);
    expect(news.length).toBe(1);
    expect(news[0].kind).toBe('rating');
    expect(news[0].severity).toBe('good');
    expect(news[0].title).toContain('Trees planted');
    expect(news[0].data.authorityRating).toBe(507);
    expect(getTownNews(state).dedupeKeys).toContain('trees:1:1');

    // A second planting adds a second unique news item.
    const second = plantTrees(state, 1);
    expect(second.ok).toBe(true);
    expect(second.authorityRating).toBe(514);
    expect(townNewsForTown(state, 1).length).toBe(2);
    expect(getTownNews(state).dedupeKeys).toContain('trees:1:2');

    // Trees cap at the maximum authority rating.
    getTownAuthorityProgress(state, 1).authorityRating = 997;
    const capped = plantTrees(state, 1);
    expect(capped.ok).toBe(true);
    expect(capped.authorityRating).toBe(TOWN_AUTHORITY_RULES.maxRating);

    // Not enough money: refused with no charge, no rating change and no extra news.
    const poor = makeWorld([makeTown()]);
    poor.money = COSTS.plantTrees - 1;
    const failed = plantTrees(poor, 1);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('Not enough money');
    expect(poor.money).toBe(COSTS.plantTrees - 1);
    expect(getAuthorityRating(poor, 1)).toBe(500);
    expect(townNewsForTown(poor, 1)).toEqual([]);
  });

  test('authority recovers +5 per game month below the starting rating', () => {
    const state = makeWorld([makeTown()]);
    const progress = getTownAuthorityProgress(state, 1);
    progress.authorityRating = 450;

    state.day = 29;
    expect(getAuthorityRating(state, 1)).toBe(450);
    state.day = 30;
    expect(getAuthorityRating(state, 1)).toBe(455);
    state.day = 90;
    expect(getAuthorityRating(state, 1)).toBe(465);

    // Recovery never raises the rating above the starting 500.
    progress.authorityRating = 498;
    state.day = 120;
    expect(getAuthorityRating(state, 1)).toBe(500);

    // Ratings above the starting value are not lowered by recovery.
    progress.authorityRating = 700;
    state.day = 300;
    expect(getAuthorityRating(state, 1)).toBe(700);
  });

  test('authority state validates, saves and loads as plain JSON', () => {
    const state = makeWorld([makeTown()]);
    recordTownAction(state, 1, 'bulldoze-road');
    plantTrees(state, 1);
    fundTownBuildings(state, 1);

    expect(validateTownAuthorityState(state.townAuthority, state.towns)).toEqual([]);
    expect(validateTownAuthorityState(null)).toEqual(['Town authority state must be an object.']);
    expect(validateTownAuthorityState({ version: 2, towns: {} })).toEqual([
      'Town authority version must be 1.',
    ]);
    expect(
      validateTownAuthorityState({
        version: 1,
        towns: {
          '1': {
            townId: 1,
            authorityRating: 2000,
            fundBuildingsDays: 91,
            lastDay: -1,
            treePlantings: -1,
          },
        },
      }),
    ).toEqual([
      'Town authority progress 1: authorityRating must be a whole number from -1000 to 1000.',
      'Town authority progress 1: fundBuildingsDays must be a whole number from 0 to 90.',
      'Town authority progress 1: lastDay must be a whole number that is zero or more.',
      'Town authority progress 1: treePlantings must be a whole number that is zero or more.',
    ]);
    expect(validateTownAuthorityState({ version: 1, towns: {} }, state.towns)).toEqual([]);
    expect(validateTownAuthorityState(createTownAuthorityState(), state.towns)).toEqual([]);
    expect(() => createTownAuthorityProgress(0)).toThrow('positive integer');

    const saved = saveTownAuthority(state);
    expect(saved.version).toBe(1);
    expect(saved.authority).toEqual(state.townAuthority);
    expect(JSON.parse(JSON.stringify(saved))).toEqual(saved);

    const restored = makeWorld([makeTown()]);
    const loaded = loadTownAuthority(restored, JSON.parse(JSON.stringify(saved)));
    expect(loaded).toEqual(state.townAuthority);
    expect(townAuthorityView(restored, 1)).toEqual(townAuthorityView(state, 1));
    expect(() => loadTownAuthority(restored, { version: 99, authority: {} })).toThrow(
      'Unsupported town authority save version',
    );
    expect(() => loadTownAuthority(restored, { version: 1, authority: null })).toThrow(
      'Invalid town authority save',
    );

    // Extra root field survives a JSON snapshot (the save validator keeps extra root fields).
    const snapshot = JSON.parse(JSON.stringify(state)) as GameState;
    expect(getAuthorityRating(snapshot, 1)).toBe(getAuthorityRating(state, 1));
    expect(tilesInArea(state, state.towns[0]).length).toBeGreaterThan(0);
  });
});
