import { describe, expect, test } from 'bun:test';
import { buildRailLine, getRailGraph } from '../../../src/sim/rail/graph';
import { getStopLayout } from '../../../src/sim/roads/stops';
import {
  RAIL_STATION_RULES,
  buildRailStation,
  bulldozeRailStationAt,
  getRailStationAt,
  getRailStationById,
  getRailTrackTiles,
  createRailStationsState,
  isRailStationRecord,
  isRailStationsState,
  listRailStations,
  quoteRailStationPlacement,
  readRailStationsState,
  removeRailStation,
  removeRailStationAt,
  sanitizeRailStationsState,
  RailStationBayController,
} from '../../../src/sim/rail/stations';
import {
  RAIL_DEPOT_RULES,
  buildRailDepot,
  getRailDepotAt,
  getRailDepotById,
  isRailDepotRecord,
  isRailDepotsState,
  listRailDepots,
  quoteRailDepotPlacement,
  readRailDepotsState,
  bulldozeRailDepotAt,
  removeRailDepot,
  removeRailDepotAt,
  sanitizeRailDepotsState,
} from '../../../src/sim/rail/depots';
import type { GameState } from '../../../src/sim/types';

function makeState(size = 9, money = 100_000): GameState {
  return {
    mapSize: size,
    heights: new Array(size * size).fill(1),
    roads: new Array(size * size).fill(false),
    money,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

function trackState(): GameState {
  const state = makeState(9, 100_000);
  expect(buildRailLine(state, { x: 1, y: 4 }, { x: 7, y: 4 }).ok).toBe(true);
  return state;
}

describe('RD-018 rail stations and depots', () => {
  test('rail station quotes and builds require adjacent track and preview cost', () => {
    const state = trackState();
    const tracks = getRailTrackTiles(state);
    expect(tracks.length).toBe(7);
    const quote = quoteRailStationPlacement(state, { tile: { x: 2, y: 3 }, orientation: 2, bays: 2 });
    expect(quote.ok).toBe(true);
    expect(quote.bays).toBe(2);
    expect(quote.capacity).toBe(20);
    expect(quote.cost).toBe(RAIL_STATION_RULES.baseCost + RAIL_STATION_RULES.extraBayCost);
    expect(quote.tiles).toHaveLength(3);
    expect((quote.trackTiles as readonly { x: number; y: number }[]).length).toBeGreaterThan(0);
    // Orientation 2 (south) with a platform along x: entry and exit are the two
    // distinct track tiles on the facing edge (anchor + facing +/- platform).
    expect(quote.entry).toEqual({ x: 1, y: 4 });
    expect(quote.exit).toEqual({ x: 3, y: 4 });
    expect(quote.entry).not.toEqual(quote.exit);

    const built = buildRailStation(state, { tile: { x: 2, y: 3 }, orientation: 2, bays: 2, name: '  Central  ' });
    expect(built.ok).toBe(true);
    expect(built.station?.entry).toEqual({ x: 1, y: 4 });
    expect(built.station?.exit).toEqual({ x: 3, y: 4 });
    expect(built.station?.entry).not.toEqual(built.station?.exit);
    expect(built.station?.name).toBe('Central');
    expect(built.station?.bays).toBe(2);
    expect(built.station?.tiles).toHaveLength(3);
    expect(state.money).toBe(99_440 - (quote.cost as number));
    expect(state.buildSpend).toBe(560 + (quote.cost as number));
    expect(state.nextId).toBe(2);
    expect(state.railStations?.version).toBe(1);
    expect(listRailStations(state)).toHaveLength(1);
    expect(getRailStationById(state, 1)?.id).toBe(1);
    expect(getRailStationAt(state, 2, 3)?.id).toBe(1);

    // No adjacent track.
    const noTrack = makeState();
    expect(quoteRailStationPlacement(noTrack, { tile: { x: 2, y: 3 }, orientation: 2 }).error).toBe(
      'Rail stations need an adjacent track tile.',
    );
    // Water, road, occupied, bounds and money.
    const water = trackState();
    water.heights[3 * 9 + 2] = 0;
    expect(quoteRailStationPlacement(water, { tile: { x: 2, y: 3 }, orientation: 2 }).error).toBe(
      'Cannot build on water.',
    );
    const roady = makeState();
    expect(buildRailLine(roady, { x: 1, y: 4 }, { x: 7, y: 4 }).ok).toBe(true);
    roady.roads![3 * 9 + 2] = true;
    expect(quoteRailStationPlacement(roady, { tile: { x: 2, y: 3 }, orientation: 2 }).error).toBe(
      'Cannot build a station on a road.',
    );
    const occupied = trackState();
    expect(buildRailStation(occupied, { tile: { x: 2, y: 3 }, orientation: 2 }).ok).toBe(true);
    expect(quoteRailStationPlacement(occupied, { tile: { x: 2, y: 3 }, orientation: 2 }).error).toBe(
      'This tile is already in use.',
    );
    expect(quoteRailStationPlacement(trackState(), { tile: { x: 9, y: 9 }, orientation: 2 }).error).toBe(
      'Outside the map.',
    );
    expect(quoteRailStationPlacement(trackState(), { tile: { x: 1.5, y: 3 }, orientation: 2 }).error).toBe(
      'Station anchor must be a whole tile coordinate.',
    );
    const poor = trackState();
    const poorQuote = quoteRailStationPlacement(poor, { tile: { x: 4, y: 3 }, orientation: 2 });
    poor.money = (poorQuote.cost as number) - 1;
    expect(buildRailStation(poor, { tile: { x: 4, y: 3 }, orientation: 2 }).error).toBe('Not enough money.');
    expect(buildRailStation(trackState(), { tile: { x: 2, y: 3 }, orientation: 2, name: '   ' }).error).toBe(
      'Station name must be 1-80 characters.',
    );
    expect(buildRailStation(trackState(), { tile: { x: 2, y: 3 }, orientation: 2, bays: 0 }).error).toBe(
      'Station bays must be a whole number from 1 to 4.',
    );
    expect(buildRailStation(trackState(), { tile: { x: 2, y: 3 }, orientation: 2, bays: 5 }).error).toBe(
      'Station bays must be a whole number from 1 to 4.',
    );
    expect(quoteRailStationPlacement(trackState(), { tile: { x: 2, y: 3 }, orientation: 5 }).error).toBe(
      'Invalid station orientation: 5.',
    );

    // A station that touches track only at an unrelated corner is rejected: track must
    // sit on the facing edge. Anchor (2,3) facing north (0) has entry (3,2), while
    // this track only touches the platform at (3,4) behind the station.
    const corner = makeState();
    expect(buildRailLine(corner, { x: 3, y: 4 }, { x: 4, y: 4 }).ok).toBe(true);
    const cornerQuote = quoteRailStationPlacement(corner, { tile: { x: 2, y: 3 }, orientation: 0 });
    expect(cornerQuote.ok).toBe(false);
    expect(cornerQuote.error).toBe('Rail station entry tile must carry rail track.');
    expect(buildRailStation(corner, { tile: { x: 2, y: 3 }, orientation: 0 }).ok).toBe(false);

    // A valid facing station (orientation 2, south) has distinct entry and exit tiles
    // on the track, and each orientation uses the same layout as getStopLayout.
    const facing = trackState();
    const facingQuote = quoteRailStationPlacement(facing, { tile: { x: 2, y: 3 }, orientation: 2 });
    expect(facingQuote.ok).toBe(true);
    expect(facingQuote.entry).toEqual({ x: 1, y: 4 });
    expect(facingQuote.exit).toEqual({ x: 3, y: 4 });
    expect(facingQuote.entry).not.toEqual(facingQuote.exit);
    expect(facingQuote.tiles).toHaveLength(3);
    for (const orientation of [0, 1, 2, 3] as const) {
      const expected = getStopLayout('rail_station', { x: 2, y: 3 }, orientation);
      const preview = quoteRailStationPlacement(facing, { tile: { x: 2, y: 3 }, orientation });
      // Every orientation that accepts track on the station's facing edge must use the
      // same footprint and entry/exit math as getStopLayout; others are rejected.
      if (preview.ok) {
        expect(preview.entry).toEqual(expected.entry);
        expect(preview.exit).toEqual(expected.exit);
        expect(preview.tiles).toEqual(expected.tiles);
      } else {
        expect(preview.error).toBe('Rail station entry tile must carry rail track.');
      }
    }

    // Removal frees tiles and ids are not reused.
    const removed = removeRailStation(state, 1);
    expect(removed.ok).toBe(true);
    expect(removed.removed?.id).toBe(1);
    expect(removed.freedTiles).toHaveLength(3);
    expect(removeRailStation(state, 1).error).toBe('Unknown station 1.');
    expect(removeRailStationAt(state, 2, 3).error).toBe('No rail station on this tile.');
    const rebuilt = buildRailStation(state, { tile: { x: 2, y: 3 }, orientation: 2 });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.station?.id).toBe(2);
    expect(removeRailStationAt(state, 2, 3).removed?.id).toBe(2);
    expect(bulldozeRailStationAt(state, 2, 3).error).toBe('No rail station on this tile.');
  });

  test('extra platforms cost more and bay queue follows multi-bay rules', () => {
    const state = trackState();
    const one = quoteRailStationPlacement(state, { tile: { x: 2, y: 3 }, orientation: 2, bays: 1 });
    const four = quoteRailStationPlacement(state, { tile: { x: 4, y: 3 }, orientation: 2, bays: 4 });
    expect(one.cost).toBe(1800);
    expect(four.cost).toBe(1800 + 3 * 1200);
    expect(four.capacity).toBe(40);

    const controller = new RailStationBayController();
    expect(controller.registerDock(1, 2)).toBe(true);
    expect(controller.requestBay(10, 1)).toBe('enter');
    expect(controller.requestBay(20, 1)).toBe('enter');
    expect(controller.requestBay(30, 1)).toBe('wait');
    expect(controller.positionOf(30, 1)).toBe(0);
    expect(controller.releaseBay(10, 1)).toBe(30);
    expect(controller.occupied(1)).toEqual([20, 30]);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.bayOf(1, 30)).toBe(2);

    // Invalid bays.
    expect(controller.registerDock(2, 0)).toBe(false);
    expect(controller.registerDock(2, 5)).toBe(false);
    expect(controller.registerDock(0, 1)).toBe(false);
  });

  test('rail depots require adjacent track and preview footprint', () => {
    const state = trackState();
    const quote = quoteRailDepotPlacement(state, { tile: { x: 2, y: 2 }, name: 'Yard' });
    expect(quote.ok).toBe(true);
    expect(quote.cost).toBe(RAIL_DEPOT_RULES.baseCost);
    expect(quote.tiles).toHaveLength(4);
    expect((quote.trackTiles as readonly { x: number; y: number }[]).length).toBeGreaterThan(0);

    const built = buildRailDepot(state, { tile: { x: 2, y: 2 }, name: '  Yard  ' });
    expect(built.ok).toBe(true);
    expect(built.depot?.name).toBe('Yard');
    expect(built.depot?.tiles).toHaveLength(4);
    expect(state.money).toBe(99_440 - RAIL_DEPOT_RULES.baseCost);
    expect(state.buildSpend).toBe(560 + RAIL_DEPOT_RULES.baseCost);
    expect(state.nextId).toBe(2);
    expect(listRailDepots(state)).toHaveLength(1);
    expect(getRailDepotById(state, 1)?.id).toBe(1);
    expect(getRailDepotAt(state, 2, 2)?.id).toBe(1);
    expect(getRailDepotAt(state, 3, 3)?.id).toBe(1);

    // No adjacent track.
    const noTrack = makeState();
    expect(quoteRailDepotPlacement(noTrack, { tile: { x: 2, y: 2 } }).error).toBe(
      'Rail depots need an adjacent track tile.',
    );
    // Water, road, occupied, bounds, name and money.
    const water = makeState();
    water.heights[2 * 9 + 2] = 0;
    expect(quoteRailDepotPlacement(water, { tile: { x: 2, y: 2 } }).error).toBe('Cannot build on water.');
    const roady = makeState();
    expect(buildRailLine(roady, { x: 1, y: 4 }, { x: 7, y: 4 }).ok).toBe(true);
    roady.roads![2 * 9 + 2] = true;
    expect(quoteRailDepotPlacement(roady, { tile: { x: 2, y: 2 } }).error).toBe(
      'Cannot build a depot on a road.',
    );
    const occupied = trackState();
    expect(buildRailDepot(occupied, { tile: { x: 2, y: 2 } }).ok).toBe(true);
    expect(quoteRailDepotPlacement(occupied, { tile: { x: 2, y: 2 } }).error).toBe('This tile is already in use.');
    expect(quoteRailDepotPlacement(trackState(), { tile: { x: 8, y: 8 } }).error).toBe(
      'Depot footprint is outside the map.',
    );
    expect(quoteRailDepotPlacement(trackState(), { tile: { x: 1.5, y: 2 } }).error).toBe(
      'Depot anchor must be a whole tile coordinate.',
    );
    const poor = trackState();
    poor.money = RAIL_DEPOT_RULES.baseCost - 1;
    expect(buildRailDepot(poor, { tile: { x: 2, y: 2 } }).error).toBe('Not enough money.');
    expect(buildRailDepot(trackState(), { tile: { x: 2, y: 2 }, name: '   ' }).error).toBe(
      'Depot name must be 1-80 characters.',
    );
    expect(buildRailDepot(trackState(), { tile: { x: 2, y: 2 }, name: 'x'.repeat(81) }).error).toBe(
      'Depot name must be 1-80 characters.',
    );

    // Removal.
    const removed = removeRailDepot(state, 1);
    expect(removed.ok).toBe(true);
    expect(removed.removed?.id).toBe(1);
    expect(removed.freedTiles).toHaveLength(4);
    expect(removeRailDepot(state, 1).error).toBe('Unknown depot 1.');
    expect(removeRailDepotAt(state, 2, 2).error).toBe('No rail depot on this tile.');
    const rebuilt = buildRailDepot(state, { tile: { x: 2, y: 2 } });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.depot?.id).toBe(2);
    expect(removeRailDepotAt(state, 2, 2).removed?.id).toBe(2);
    expect(bulldozeRailDepotAt(state, 2, 2).error).toBe('No rail depot on this tile.');
  });

  test('rail station and depot state round trips through JSON', () => {
    const state = trackState();
    expect(buildRailStation(state, { tile: { x: 2, y: 3 }, orientation: 2, bays: 2 }).ok).toBe(true);
    expect(buildRailDepot(state, { tile: { x: 5, y: 2 } }).ok).toBe(true);
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    expect(isRailStationsState(saved.railStations, 9)).toBe(true);
    expect(isRailDepotsState(saved.railDepots, 9)).toBe(true);
    expect(sanitizeRailStationsState(saved.railStations, 9)?.stations).toHaveLength(1);
    expect(sanitizeRailDepotsState(saved.railDepots, 9)?.depots).toHaveLength(1);
    expect(readRailStationsState(saved)?.stations).toHaveLength(1);
    expect(readRailDepotsState(saved)?.depots).toHaveLength(1);
    expect(isRailStationRecord(saved.railStations!.stations[0], 9)).toBe(true);
    expect(isRailDepotRecord(saved.railDepots!.depots[0], 9)).toBe(true);
    expect(isRailStationsState(saved.railStations)).toBe(true);
    expect(isRailDepotsState(saved.railDepots)).toBe(true);
    expect(isRailStationsState(saved.railStations, 2)).toBe(false);
    expect(isRailDepotsState(saved.railDepots, 2)).toBe(false);
    expect(sanitizeRailStationsState(saved.railStations, 2)?.stations).toEqual([]);
    expect(sanitizeRailDepotsState(saved.railDepots, 2)?.depots).toEqual([]);
    expect(createRailStationsState()).toEqual({ version: 1, stations: [] });
    // createRailDepotsState not exported; check via sanitize of empty.
    expect(sanitizeRailDepotsState({ version: 1, depots: [] }, 9)).toEqual({ version: 1, depots: [] });
  });
});
