import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  TOWN_STOP_RULES,
  addTownStopBay,
  createTownStopsState,
  getTownStops,
  placeTownStop,
  quoteTownStopPlacement,
  removeTownStop,
  removeTownStopAt,
  townStopCoverage,
  townStopLinks,
  townStopRecords,
  validateTownStopsState,
  type TownStopsState,
} from '../../src/sim/roads/townStops';
import { placeStop } from '../../src/sim/roads/stops';
import {
  addTownStopBayAt,
  allTownStopViews,
  deliverToTownStop,
  quoteTownStop,
  removeTownStopAtTile,
  removeTownStopById,
  townStopSummary,
  townStopView,
  townStopsForTown,
  townStopsServingTown,
} from '../../src/sim/towns/stops';
import { getTownDemandProgress } from '../../src/sim/towns/demand';
import type { GameState, TileCoord, TownBuilding, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

const SIZE = 15;
const CENTER: TileCoord = { x: 7, y: 7 };
const ANCHOR: TileCoord = { x: 7, y: 6 };
const ROAD_ENTRY: TileCoord = { x: 8, y: 6 };
const ROAD_EXIT: TileCoord = { x: 6, y: 6 };

function tileKey(tile: TileCoord): string {
  return `${tile.x},${tile.y}`;
}

function makeBuilding(tile: TileCoord): TownBuilding {
  return { tile: { ...tile }, variant: 0, floors: 1, rotation: 0 };
}

function makeTownWorld(options: { roads?: boolean } = {}): GameState {
  const town: TownState = {
    id: 1,
    name: 'Stopville',
    kind: 'village',
    tile: { ...CENTER },
    buildings: [makeBuilding(CENTER)],
  };
  const farTown: TownState = {
    id: 2,
    name: 'Faraway',
    kind: 'village',
    tile: { x: 13, y: 1 },
    buildings: [makeBuilding({ x: 13, y: 1 })],
  };
  const roads = new Array<boolean>(SIZE * SIZE).fill(false);
  if (options.roads !== false) {
    // Road line east from the stop entry, then south along the map edge.
    for (let x = 8; x <= 14; x++) roads[6 * SIZE + x] = true;
    roads[5 * SIZE + 14] = true;
    roads[4 * SIZE + 14] = true;
    roads[3 * SIZE + 14] = true;
    roads[2 * SIZE + 14] = true;
    roads[1 * SIZE + 14] = true;
  }
  return {
    version: 9,
    seed: 1,
    mapSize: SIZE,
    heights: new Array<number>(SIZE * SIZE).fill(1),
    roads,
    money: 50_000,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries: [],
    towns: [town, farTown],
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

function setTile(state: GameState, tile: TileCoord, value: boolean): void {
  state.roads![tile.y * state.mapSize + tile.x] = value;
}

function setHeight(state: GameState, tile: TileCoord, value: number): void {
  state.heights[tile.y * state.mapSize + tile.x] = value;
}

function parkRoad(state: GameState): void {
  setTile(state, ROAD_ENTRY, false);
}

function roadTiles(state: GameState): TileCoord[] {
  return state.roads!.flatMap((isRoad, index) =>
    isRoad ? [{ x: index % state.mapSize, y: Math.floor(index / state.mapSize) }] : [],
  );
}

describe('TWN-006 town stops', () => {
  test('placement rule quotes footprint, road entry, bays, catchment and cost', () => {
    const state = makeTownWorld();
    const quote = quoteTownStopPlacement(state, 1, { tile: ANCHOR, bays: 1, name: 'Central Stop' });
    expect(quote.ok).toBe(true);
    expect(quote.townId).toBe(1);
    expect(quote.kind).toBe('truck_stop');
    expect(quote.orientation).toBe(1);
    expect(quote.bays).toBe(1);
    expect(quote.tile).toEqual(ANCHOR);
    expect(quote.tiles).toEqual([ANCHOR]);
    expect(quote.entry).toEqual(ROAD_ENTRY);
    expect(quote.exit).toEqual(ROAD_EXIT);
    expect(quote.roadEntry).toEqual(ROAD_ENTRY);
    expect(quote.capacity).toBe(10);
    expect(quote.catchmentRadius).toBe(4);
    expect(quote.roadReach).toBe(8);
    expect(typeof quote.cost).toBe('number');
    expect((quote.cost as number) > 0).toBe(true);

    const named = quoteTownStop(state, 1, { tile: ANCHOR, orientation: 1, bays: 2 });
    expect(named.ok).toBe(true);
    expect(named.orientation).toBe(1);
    expect(named.capacity).toBe(20);
    expect(named.catchmentRadius).toBe(5);
    expect(named.roadReach).toBe(10);

    // Wrong explicit orientation: west entry is land without a road.
    const wrongFacing = quoteTownStopPlacement(state, 1, { tile: ANCHOR, orientation: 3 });
    expect(wrongFacing.ok).toBe(false);
    expect(wrongFacing.error).toContain('face a road tile');

    // Town stop must be inside the town radius + slack and next to a town building.
    const outside = quoteTownStopPlacement(state, 1, { tile: { x: 11, y: 7 } });
    expect(outside.ok).toBe(false);
    expect(outside.error).toContain('within the town radius');
    const stray = quoteTownStopPlacement(state, 1, { tile: { x: 5, y: 7 } });
    expect(stray.ok).toBe(false);
    expect(stray.error).toContain('next to a town building');
    const unknownTown = quoteTownStopPlacement(state, 999, { tile: ANCHOR });
    expect(unknownTown.ok).toBe(false);
    expect(unknownTown.error).toContain('Unknown town 999');
    const badTownId = quoteTownStopPlacement(state, 0, { tile: ANCHOR });
    expect(badTownId.ok).toBe(false);
    expect(badTownId.error).toContain('Town id');
    const badTile = quoteTownStopPlacement(state, 1, { tile: { x: -1, y: 7 } });
    expect(badTile.ok).toBe(false);
    expect(badTile.error).toContain('outside the map');
    const badOrientation = quoteTownStopPlacement(state, 1, {
      tile: ANCHOR,
      orientation: 9 as never,
    });
    expect(badOrientation.ok).toBe(false);
    expect(badOrientation.error).toContain('orientation');
    const badBays = quoteTownStopPlacement(state, 1, { tile: ANCHOR, bays: 0 });
    expect(badBays.ok).toBe(false);
    expect(badBays.error).toContain('Stop bays');
    const tooManyBays = quoteTownStopPlacement(state, 1, { tile: ANCHOR, bays: 5 });
    expect(tooManyBays.ok).toBe(false);
    expect(tooManyBays.error).toContain('Stop bays');
  });

  test('placement rule rejects water, roads, missing roads and occupied tiles', () => {
    const noRoad = makeTownWorld({ roads: false });
    const noRoadQuote = quoteTownStopPlacement(noRoad, 1, { tile: ANCHOR });
    expect(noRoadQuote.ok).toBe(false);
    expect(noRoadQuote.error).toContain('face a road tile');
    const noRoadPlace = placeTownStop(noRoad, 1, { tile: ANCHOR });
    expect(noRoadPlace.ok).toBe(false);
    expect(noRoadPlace.stop).toBeUndefined();

    const water = makeTownWorld();
    setHeight(water, ANCHOR, 0);
    const waterQuote = quoteTownStopPlacement(water, 1, { tile: ANCHOR });
    expect(waterQuote.ok).toBe(false);
    expect(waterQuote.error).toContain('water');

    const onRoad = makeTownWorld();
    setTile(onRoad, ANCHOR, true);
    const onRoadQuote = quoteTownStopPlacement(onRoad, 1, { tile: ANCHOR });
    expect(onRoadQuote.ok).toBe(false);
    expect(onRoadQuote.error).toContain('road');

    const occupied = makeTownWorld();
    const first = placeTownStop(occupied, 1, { tile: ANCHOR });
    expect(first.ok).toBe(true);
    const secondQuote = quoteTownStopPlacement(occupied, 1, { tile: ANCHOR });
    expect(secondQuote.ok).toBe(false);
    expect(secondQuote.error).toContain('in use');
    const second = placeTownStop(occupied, 1, { tile: ANCHOR });
    expect(second.ok).toBe(false);
    expect(second.stop).toBeUndefined();
  });

  test('placing a town stop links RD-008 stop state and exposes coverage and bays', () => {
    const state = makeTownWorld();
    const placed = placeTownStop(state, 1, { tile: ANCHOR, name: 'Central Stop' });
    expect(placed.ok).toBe(true);
    const stop = placed.stop;
    expect(stop).toBeDefined();
    if (!stop) return;
    expect(stop.id).toBe(100);
    expect(state.nextId).toBe(101);
    expect(stop.kind).toBe('truck_stop');
    expect(stop.name).toBe('Central Stop');
    expect(stop.tile).toEqual(ANCHOR);
    expect(stop.orientation).toBe(1);
    expect(stop.tiles).toEqual([ANCHOR]);
    expect(stop.entry).toEqual(ROAD_ENTRY);
    expect(stop.exit).toEqual(ROAD_EXIT);
    expect(stop.bays).toBe(1);
    expect(stop.industryId).toBeNull();
    expect(state.stopBays?.stops).toHaveLength(1);
    expect(state.stopBays?.stops[0].id).toBe(stop.id);

    expect(TOWN_STOP_RULES.kind).toBe('truck_stop');
    expect(TOWN_STOP_RULES.radiusSlack).toBe(0.4);
    expect(TOWN_STOP_RULES.maxBays).toBe(4);
    expect(placed.link).toEqual({ stopId: stop.id, townId: 1 });
    expect(townStopLinks(state)).toEqual([{ stopId: stop.id, townId: 1 }]);
    expect(townStopRecords(state)).toHaveLength(1);
    expect(townStopRecords(state)[0].stop.id).toBe(stop.id);

    const coverage = townStopCoverage(state, stop.id);
    expect(coverage.stopId).toBe(stop.id);
    expect(coverage.townId).toBe(1);
    expect(coverage.roadConnected).toBe(true);
    expect(coverage.servesTown).toBe(true);
    expect(coverage.townIds).toEqual([1]);
    expect(coverage.townIds).not.toContain(2);
    expect(coverage.industryIds).toEqual([]);
    expect(coverage.coverage.catchment.bays).toBe(1);
    expect(coverage.coverage.catchment.radius).toBe(4);
    expect(coverage.coverage.catchment.roadReach).toBe(8);
    expect(coverage.coverage.catchment.roadConnected).toBe(true);
    expect(coverage.coverage.catchment.accessTiles).toEqual([ROAD_ENTRY]);
    expect(coverage.coverage.catchment.tiles.some((tile) => tile.x === 7 && tile.y === 7)).toBe(
      true,
    );
    // The road walk reaches the end of the road within road reach 8, beyond the local radius.
    const edgeRoad = { x: 14, y: 5 };
    const edgeEntry = coverage.coverage.catchment.tiles.find(
      (tile) => tile.x === edgeRoad.x && tile.y === edgeRoad.y,
    );
    expect(edgeEntry).toBeDefined();
    expect(edgeEntry?.via).toBe('road');
    expect(edgeEntry?.distance).toBe(8);
    expect(coverage.coverage.catchment.tiles.some((tile) => tile.x === 14 && tile.y === 4)).toBe(
      false,
    );

    const view = townStopView(state, stop.id);
    expect(view.stopId).toBe(stop.id);
    expect(view.stopName).toBe('Central Stop');
    expect(view.townId).toBe(1);
    expect(view.townName).toBe('Stopville');
    expect(view.kind).toBe('truck_stop');
    expect(view.tile).toEqual(ANCHOR);
    expect(view.orientation).toBe(1);
    expect(view.entry).toEqual(ROAD_ENTRY);
    expect(view.exit).toEqual(ROAD_EXIT);
    expect(view.roadEntry).toEqual(ROAD_ENTRY);
    expect(view.bays).toBe(1);
    expect(view.capacity).toBe(10);
    expect(view.catchmentRadius).toBe(4);
    expect(view.roadReach).toBe(8);
    expect(view.roadConnected).toBe(true);
    expect(view.servesTown).toBe(true);
    expect(view.coveredTownBuildingCount).toBe(1);
    expect(view.coveredTownIds).toEqual([1]);
    expect(view.coveredIndustryIds).toEqual([]);
    expect(view.roadAccessTiles).toEqual([ROAD_ENTRY]);
    expect(view.coveredTileCount).toBe(coverage.coverage.catchment.tiles.length);
    expect(allTownStopViews(state)).toHaveLength(1);

    // Bays add capacity and catchment, up to four.
    const bay2 = addTownStopBay(state, stop.id);
    expect(bay2.ok).toBe(true);
    expect(bay2.stop?.bays).toBe(2);
    expect(bay2.addedCost).toBe(150);
    expect(bay2.capacity).toBe(20);
    expect(bay2.catchmentRadius).toBe(5);
    expect(bay2.roadReach).toBe(10);
    const view2 = townStopView(state, stop.id);
    expect(view2.bays).toBe(2);
    expect(view2.capacity).toBe(20);
    expect(view2.catchmentRadius).toBe(5);
    expect(view2.roadReach).toBe(10);
    expect(view2.coveredTileCount).toBeGreaterThan(view.coveredTileCount);
    const coverage2 = townStopCoverage(state, stop.id);
    expect(coverage2.coverage.catchment.tiles.some((tile) => tile.x === 14 && tile.y === 3)).toBe(
      true,
    );
    expect(coverage2.coverage.catchment.tiles.some((tile) => tile.x === 14 && tile.y === 4)).toBe(
      true,
    );
    expect(coverage2.coverage.catchment.tiles.some((tile) => tile.x === 14 && tile.y === 2)).toBe(
      false,
    );
    expect(townStopSummary(state, 1)).toEqual({
      townId: 1,
      stopCount: 1,
      connectedCount: 1,
      servingCount: 1,
      totalBays: 2,
      totalCapacity: 20,
      stopIds: [stop.id],
    });
    expect(townStopsForTown(state, 1)).toHaveLength(1);
    expect(townStopsServingTown(state, 1)).toHaveLength(1);
    expect(addTownStopBayAt(state, stop.id).stop?.bays).toBe(3);
    expect(addTownStopBay(state, stop.id).stop?.bays).toBe(4);
    const over = addTownStopBay(state, stop.id);
    expect(over.ok).toBe(false);
    expect(over.error).toContain('maximum of 4 bays');
  });

  test('town stops serve town demand through a connected covering stop', () => {
    const state = makeTownWorld();
    const placed = placeTownStop(state, 1, { tile: ANCHOR });
    expect(placed.ok).toBe(true);
    const stopId = placed.stop?.id as number;

    const delivered = deliverToTownStop(state, stopId, 'mail', 2);
    expect(delivered.stopId).toBe(stopId);
    expect(delivered.townId).toBe(1);
    expect(delivered.cargoId).toBe('mail');
    expect(delivered.amount).toBe(2);
    expect(delivered.demand.category).toBe('mail');
    expect(delivered.demand.stock).toBe(2);
    expect(delivered.demand.delivered).toBe(2);
    expect(delivered.demand.stockByCategory.mail).toBe(2);
    expect(delivered.demand.growth.totalGrowthPoints).toBeGreaterThan(0);
    expect(state.towns[0].buildings).toHaveLength(1);
    const progress = getTownDemandProgress(state, 1);
    expect(progress.delivered.mail).toBe(2);
    expect(progress.deliveredByCargo.mail).toBe(2);

    // Fuel also feeds town demand through the stop.
    const fuel = deliverToTownStop(state, stopId, 'fuel', 1);
    expect(fuel.demand.category).toBe('fuel');
    expect(fuel.demand.stock).toBe(1);
    expect(getTownDemandProgress(state, 1).delivered.fuel).toBe(1);

    // Cargo towns do not accept is rejected.
    expect(() => deliverToTownStop(state, stopId, 'grain', 1)).toThrow('not accepted by towns');
    expect(() => deliverToTownStop(state, 9999, 'mail', 1)).toThrow('Unknown town stop');
    expect(() => deliverToTownStop(state, stopId, 'mail', -1)).toThrow('whole number');

    // Without the entry road the stop is not road connected and cannot deliver.
    parkRoad(state);
    const disconnected = townStopCoverage(state, stopId);
    expect(disconnected.roadConnected).toBe(false);
    expect(townStopView(state, stopId).roadConnected).toBe(false);
    expect(townStopSummary(state, 1).connectedCount).toBe(0);
    expect(() => deliverToTownStop(state, stopId, 'mail', 1)).toThrow('not connected to a road');
    setTile(state, ROAD_ENTRY, true);
    expect(townStopCoverage(state, stopId).roadConnected).toBe(true);
    expect(deliverToTownStop(state, stopId, 'mail', 1).demand.stock).toBe(3);
    expect(townStopSummary(state, 1).connectedCount).toBe(1);

    // A plain RD-008 stop is not a town stop.
    const plain = placeStop(state, { kind: 'truck_stop', tile: { x: 3, y: 3 }, orientation: 1 });
    expect(plain.ok).toBe(true);
    const plainId = plain.stop?.id as number;
    expect(() => deliverToTownStop(state, plainId, 'mail', 1)).toThrow('Unknown town stop');
    expect(() => townStopView(state, plainId)).toThrow('Unknown town stop');
    expect(() => townStopCoverage(state, plainId)).toThrow('Unknown town stop');
  });

  test('removing a town stop frees its tile and never reuses its id', () => {
    const state = makeTownWorld();
    const placed = placeTownStop(state, 1, { tile: ANCHOR, bays: 1 });
    const stopId = placed.stop?.id as number;
    expect(placed.ok).toBe(true);
    expect(stopId).toBe(100);

    const removed = removeTownStop(state, stopId);
    expect(removed.ok).toBe(true);
    expect(removed.removed?.id).toBe(stopId);
    expect(removed.freedTiles).toEqual([ANCHOR]);
    expect(state.stopBays?.stops).toHaveLength(0);
    expect(townStopLinks(state)).toEqual([]);
    expect(townStopRecords(state)).toEqual([]);
    expect(townStopsForTown(state, 1)).toEqual([]);
    expect(allTownStopViews(state)).toEqual([]);
    expect(townStopSummary(state, 1).stopCount).toBe(0);
    expect(() => townStopView(state, stopId)).toThrow('Unknown town stop');
    expect(() => townStopCoverage(state, stopId)).toThrow('Unknown town stop');
    expect(() => deliverToTownStop(state, stopId, 'mail', 1)).toThrow('Unknown town stop');
    const again = removeTownStop(state, stopId);
    expect(again.ok).toBe(false);
    expect(again.error).toContain('Unknown town stop');
    expect(removeTownStop(state, 0).ok).toBe(false);

    // The freed tile can hold a new stop, with a fresh id.
    const replacement = placeTownStop(state, 1, { tile: ANCHOR, bays: 2, name: 'New Stop' });
    expect(replacement.ok).toBe(true);
    expect(replacement.stop?.id).toBeGreaterThan(stopId);
    expect(replacement.stop?.bays).toBe(2);
    expect(townStopLinks(state)).toEqual([{ stopId: replacement.stop?.id as number, townId: 1 }]);

    // Removal by any footprint tile works and clears the link.
    const byTile = removeTownStopAt(state, ANCHOR.x, ANCHOR.y);
    expect(byTile.ok).toBe(true);
    expect(byTile.removed?.id).toBe(replacement.stop?.id as number);
    expect(state.stopBays?.stops).toHaveLength(0);
    expect(townStopLinks(state)).toEqual([]);
    const byTileAgain = removeTownStopAt(state, ANCHOR.x, ANCHOR.y);
    expect(byTileAgain.ok).toBe(false);
    expect(byTileAgain.error).toContain('No town stop on this tile');
    expect(removeTownStopAtTile(state, ANCHOR.x, ANCHOR.y).ok).toBe(false);
    expect(removeTownStopById(state, replacement.stop?.id as number).ok).toBe(false);
    expect(removeTownStopAt(state, 1.5, 7).ok).toBe(false);

    // A plain RD-008 stop is not removed through town stop removal.
    const plain = placeStop(state, { kind: 'truck_stop', tile: { x: 3, y: 3 }, orientation: 1 });
    const plainId = plain.stop?.id as number;
    expect(removeTownStop(state, plainId).ok).toBe(false);
    const plainAt = removeTownStopAt(state, 3, 3);
    expect(plainAt.ok).toBe(false);
    expect(plainAt.error).toContain('No town stop on this tile');
    expect(state.stopBays?.stops.some((stop) => stop.id === plainId)).toBe(true);
  });

  test('town stop links save safely and validate cleanly', () => {
    expect(validateTownStopsState(createTownStopsState())).toEqual([]);
    expect(validateTownStopsState(createTownStopsState(), [])).toEqual([]);
    expect(validateTownStopsState(null)).toEqual(['Town stops state must be an object.']);
    expect(validateTownStopsState({ version: 2, stops: [] })).toContain(
      'Town stops version must be 1.',
    );
    expect(
      validateTownStopsState({ version: 1, stops: [{ stopId: 1, townId: 1 }, { stopId: 1, townId: 2 }] }),
    ).toContain('Town stop link 1: stopId 1 is repeated.');
    const town = makeTownWorld().towns[0];
    expect(
      validateTownStopsState({ version: 1, stops: [{ stopId: 1, townId: 9 }] }, [town]),
    ).toContain('Town stop link 0: unknown town id 9.');
    expect(
      validateTownStopsState({ version: 1, stops: [{ stopId: 0, townId: 1 }] }),
    ).toContain('Town stop link 0: stopId must be a positive whole number.');

    const state = makeTownWorld();
    expect(getTownStops(state)).toEqual({ version: 1, stops: [] });
    (state as GameState & { townStops?: TownStopsState }).townStops = {
      version: 1,
      stops: [{ stopId: 999, townId: 999 }],
    };
    expect(getTownStops(state)).toEqual({ version: 1, stops: [] });

    const placed = placeTownStop(state, 1, { tile: ANCHOR });
    expect(placed.ok).toBe(true);
    const serialized = JSON.stringify(state.townStops);
    const parsed = JSON.parse(serialized) as TownStopsState;
    expect(parsed.version).toBe(1);
    expect(parsed.stops).toEqual([{ stopId: placed.stop?.id as number, townId: 1 }]);
    expect(validateTownStopsState(parsed, state.towns)).toEqual([]);

    // The state stays plain JSON: no functions or Three.js objects.
    expect(JSON.parse(JSON.stringify(townStopView(state, placed.stop?.id as number)))).toEqual(
      townStopView(state, placed.stop?.id as number),
    );
    const roads = roadTiles(state);
    expect(roads.length).toBeGreaterThan(0);
    expect(roads.every((tile) => tileKey(tile).split(',').length === 2)).toBe(true);

    // Source files stay plain TypeScript with no Three.js imports.
    for (const file of [
      'src/sim/roads/townStops.ts',
      'src/sim/towns/stops.ts',
    ]) {
      const text = readFileSync(file, 'utf8');
      expect(text).toContain('Plain TypeScript, no Three.js');
      expect(text).not.toContain("from 'three'");
    }
  });
});
