import { describe, expect, test } from 'bun:test';
import {
  AIRPORT_KINDS,
  AIRPORT_KIND_DEFS,
  AIRPORT_RULES,
  AirportRunwayController,
  buildAirport,
  bulldozeAirportAt,
  createAirportsState,
  getAirportAt,
  getAirportById,
  isAirportKind,
  isAirportsState,
  isAirportRecord,
  listAirports,
  quoteAirportPlacement,
  readAirportsState,
  removeAirport,
  removeAirportAt,
  sanitizeAirportsState,
  airportAcceptsAircraft,
} from '../../../src/sim/air/airports';
import {
  FLIGHT_RULES,
  airportSizeOk,
  flightDistance,
  flightPhase,
  flightPosition,
  flightPositionAtTick,
  planFlightLeg,
} from '../../../src/sim/air/flight';
import type { GameState } from '../../../src/sim/types';

function makeState(size = 12, money = 100_000): GameState {
  return {
    mapSize: size,
    heights: new Array(size * size).fill(1),
    roads: new Array(size * size).fill(false),
    money,
    buildSpend: 0,
    nextId: 1,
  } as unknown as GameState;
}

// Flat land with a 1-tile height step across the map (all height 1).
function flatState(size = 12, money = 100_000): GameState {
  return makeState(size, money);
}

describe('RD-020 airports and flights', () => {
  test('airport kinds place on flat land with footprint, height step, bays and cost', () => {
    expect(AIRPORT_KINDS).toEqual(['airstrip', 'regional', 'international', 'hangar']);
    expect(AIRPORT_KIND_DEFS.airstrip).toMatchObject({
      label: 'Airstrip',
      role: 'airport',
      footprintSize: 3,
      footprintTiles: 9,
      baseCost: 6000,
      bays: 1,
      maxAircraftClass: 'feeder',
      minAircraftClass: 'feeder',
    });
    expect(AIRPORT_KIND_DEFS.regional).toMatchObject({
      footprintSize: 5,
      footprintTiles: 25,
      baseCost: 18000,
      bays: 2,
      maxAircraftClass: 'regional',
      minAircraftClass: 'feeder',
    });
    expect(AIRPORT_KIND_DEFS.international).toMatchObject({
      footprintSize: 7,
      footprintTiles: 49,
      baseCost: 45000,
      bays: 4,
      maxAircraftClass: 'wide_body',
      minAircraftClass: 'feeder',
    });
    expect(AIRPORT_KIND_DEFS.hangar).toMatchObject({
      role: 'hangar',
      footprintSize: 2,
      footprintTiles: 4,
      baseCost: 2000,
      bays: 0,
    });
    expect(isAirportKind('airstrip')).toBe(true);
    expect(isAirportKind('pier')).toBe(false);
    expect(airportAcceptsAircraft('airstrip', 'feeder')).toBe(true);
    expect(airportAcceptsAircraft('airstrip', 'regional')).toBe(false);
    expect(airportAcceptsAircraft('regional', 'feeder')).toBe(true);
    expect(airportAcceptsAircraft('regional', 'regional')).toBe(true);
    expect(airportAcceptsAircraft('regional', 'jet')).toBe(false);
    expect(airportAcceptsAircraft('international', 'wide_body')).toBe(true);
    expect(airportAcceptsAircraft('hangar', 'feeder')).toBe(false);

    const state = flatState(12, 100_000);
    const airstrip = quoteAirportPlacement(state, 'airstrip', { x: 0, y: 0 });
    expect(airstrip.ok).toBe(true);
    expect(airstrip.label).toBe('Airstrip');
    expect(airstrip.bays).toBe(1);
    expect(airstrip.maxAircraftClass).toBe('feeder');
    expect(airstrip.cost).toBe(6000);
    expect(airstrip.tiles).toHaveLength(9);
    const regional = quoteAirportPlacement(state, 'regional', { x: 0, y: 0 });
    // Overlaps airstrip if same tile; quote does not check overlap with itself, but build does.
    // Place regional at (0,4) to avoid overlap.
    const regionalQuote = quoteAirportPlacement(state, 'regional', { x: 0, y: 4 });
    expect(regionalQuote.ok).toBe(true);
    expect(regionalQuote.bays).toBe(2);
    expect(regionalQuote.cost).toBe(18000);
    const international = quoteAirportPlacement(state, 'international', { x: 0, y: 0 });
    expect(international.ok).toBe(true);
    expect(international.bays).toBe(4);
    expect(international.cost).toBe(45000);
    const hangar = quoteAirportPlacement(state, 'hangar', { x: 9, y: 9 });
    expect(hangar.ok).toBe(true);
    expect(hangar.bays).toBe(0);
    expect(hangar.cost).toBe(2000);

    // Build all four.
    const buildState = flatState(12, 100_000);
    const a = buildAirport(buildState, 'airstrip', { x: 0, y: 0 });
    const r = buildAirport(buildState, 'regional', { x: 0, y: 4 });
    const i = buildAirport(buildState, 'international', { x: 0, y: 0 });
    // international overlaps airstrip at (0,0); expect fail.
    expect(i.ok).toBe(false);
    expect(i.error).toBe('This tile is already in use.');
    const i2 = buildAirport(buildState, 'international', { x: 5, y: 0 });
    const h = buildAirport(buildState, 'hangar', { x: 9, y: 9 });
    expect(a.ok).toBe(true);
    expect(r.ok).toBe(true);
    expect(i2.ok).toBe(true);
    expect(h.ok).toBe(true);
    expect(a.airport?.kind).toBe('airstrip');
    expect(a.airport?.name).toBe('Airstrip 1');
    expect(r.airport?.kind).toBe('regional');
    expect(i2.airport?.kind).toBe('international');
    expect(h.airport?.kind).toBe('hangar');
    expect(buildState.money).toBe(100_000 - 6000 - 18000 - 45000 - 2000);
    expect(buildState.buildSpend).toBe(6000 + 18000 + 45000 + 2000);
    expect(buildState.nextId).toBe(5);
    expect(listAirports(buildState)).toHaveLength(4);
    expect(getAirportById(buildState, 1)?.kind).toBe('airstrip');
    expect(getAirportAt(buildState, 0, 0)?.id).toBe(1);
    expect(getAirportAt(buildState, 9, 9)?.id).toBe(4);

    // Height step > 1 rejects.
    const stepped = flatState(12, 100_000);
    stepped.heights[1 * 12 + 1] = 3;
    expect(quoteAirportPlacement(stepped, 'airstrip', { x: 0, y: 0 }).error).toBe(
      'Airport footprint must be nearly flat (height difference at most 1).',
    );
    // Water rejects.
    const water = flatState(12, 100_000);
    water.heights[0] = 0;
    expect(quoteAirportPlacement(water, 'airstrip', { x: 0, y: 0 }).error).toBe('Cannot build on water.');
    // Road rejects.
    const roady = flatState(12, 100_000);
    roady.roads![0] = true;
    expect(quoteAirportPlacement(roady, 'airstrip', { x: 0, y: 0 }).error).toBe('Cannot build an airport on a road.');
    // Bounds and occupied.
    expect(quoteAirportPlacement(flatState(12), 'international', { x: 8, y: 8 }).error).toBe(
      'Airport footprint is outside the map.',
    );
    expect(quoteAirportPlacement(flatState(12), 'airstrip', { x: 12, y: 0 }).error).toBe('Outside the map.');
    expect(quoteAirportPlacement(flatState(12), 'airstrip', { x: 1.5, y: 0 }).error).toBe(
      'Airport anchor must be a whole tile coordinate.',
    );
    expect(quoteAirportPlacement(flatState(12), 'pier' as AirportKind, { x: 0, y: 0 }).error).toBe(
      'Unknown airport kind: pier.',
    );
    const occupied = flatState(12, 100_000);
    expect(buildAirport(occupied, 'airstrip', { x: 0, y: 0 }).ok).toBe(true);
    expect(quoteAirportPlacement(occupied, 'hangar', { x: 0, y: 0 }).error).toBe('This tile is already in use.');
    // Money.
    const poor = flatState(12, 5999);
    expect(buildAirport(poor, 'airstrip', { x: 0, y: 0 }).error).toBe('Not enough money.');
    expect(poor.money).toBe(5999);
    expect(poor.buildSpend).toBe(0);
    expect(poor.airports).toBeUndefined();
    // Name validation.
    expect(buildAirport(flatState(12), 'airstrip', { x: 0, y: 0 }, { name: '   ' }).error).toBe(
      'Airport name must be 1-80 characters.',
    );
    expect(buildAirport(flatState(12), 'airstrip', { x: 0, y: 0 }, { name: 'x'.repeat(81) }).error).toBe(
      'Airport name must be 1-80 characters.',
    );
    const named = buildAirport(flatState(12), 'airstrip', { x: 0, y: 0 }, { name: '  North Field  ' });
    expect(named.ok).toBe(true);
    expect(named.airport?.name).toBe('North Field');
    // Removal.
    const state2 = flatState(12, 100_000);
    expect(buildAirport(state2, 'airstrip', { x: 0, y: 0 }).ok).toBe(true);
    const removed = removeAirport(state2, 1);
    expect(removed.ok).toBe(true);
    expect(removed.removed?.id).toBe(1);
    expect(removed.freedTiles).toHaveLength(9);
    expect(removeAirport(state2, 1).error).toBe('Unknown airport 1.');
    expect(removeAirportAt(state2, 0, 0).error).toBe('No airport on this tile.');
    const rebuilt = buildAirport(state2, 'airstrip', { x: 0, y: 0 });
    expect(rebuilt.ok).toBe(true);
    expect(rebuilt.airport?.id).toBe(2);
    expect(removeAirportAt(state2, 0, 0).removed?.id).toBe(2);
    expect(bulldozeAirportAt(state2, 0, 0).error).toBe('No airport on this tile.');
    // Invalid state.
    expect(quoteAirportPlacement(null as unknown as GameState, 'airstrip', { x: 0, y: 0 }).error).toBe(
      'Invalid map state.',
    );
  });

  test('flight legs are direct segments with range and airport size checks', () => {
    expect(flightDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(flightDistance({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(0);
    expect(airportSizeOk('regional', 'regional')).toBe(true);
    expect(airportSizeOk('regional', 'international')).toBe(false);
    expect(airportAcceptsAircraft('international', 'wide_body')).toBe(true);
    expect(airportSizeOk('hangar', 'feeder')).toBe(false);

    const leg = planFlightLeg({
      from: { x: 0, y: 0 },
      to: { x: 3, y: 4 },
      range: 10,
      speedTilesPerSec: 2,
      minAirport: 'regional',
      fromAirportKind: 'regional',
      toAirportKind: 'international',
    });
    expect(leg.ok).toBe(true);
    expect(leg.distance).toBe(5);
    expect(leg.ticks).toBe(FLIGHT_RULES.takeoffTicks + Math.round((5 / 2) * 10) + FLIGHT_RULES.landingTicks);
    expect(leg.takeoffTicks).toBe(FLIGHT_RULES.takeoffTicks);
    expect(leg.landingTicks).toBe(FLIGHT_RULES.landingTicks);
    expect(leg.cruiseTicks).toBe(25);

    // Range reject.
    const range = planFlightLeg({
      from: { x: 0, y: 0 },
      to: { x: 3, y: 4 },
      range: 4,
      speedTilesPerSec: 2,
      minAirport: 'airstrip',
      fromAirportKind: 'airstrip',
      toAirportKind: 'airstrip',
    });
    expect(range.ok).toBe(false);
    expect(range.error).toBe('Flight leg exceeds aircraft range.');
    expect(range.distance).toBe(5);

    // Airport size reject.
    const smallFrom = planFlightLeg({
      from: { x: 0, y: 0 },
      to: { x: 3, y: 4 },
      range: 10,
      speedTilesPerSec: 2,
      minAirport: 'regional',
      fromAirportKind: 'airstrip',
      toAirportKind: 'international',
    });
    expect(smallFrom.ok).toBe(false);
    expect(smallFrom.error).toBe('Departure airport is too small for this aircraft.');
    const smallTo = planFlightLeg({
      from: { x: 0, y: 0 },
      to: { x: 3, y: 4 },
      range: 10,
      speedTilesPerSec: 2,
      minAirport: 'regional',
      fromAirportKind: 'international',
      toAirportKind: 'airstrip',
    });
    expect(smallTo.ok).toBe(false);
    expect(smallTo.error).toBe('Destination airport is too small for this aircraft.');

    // Same airport and bad inputs.
    expect(
      planFlightLeg({
        from: { x: 0, y: 0 },
        to: { x: 0, y: 0 },
        range: 10,
        speedTilesPerSec: 2,
        minAirport: 'airstrip',
        fromAirportKind: 'airstrip',
        toAirportKind: 'airstrip',
      }).error,
    ).toBe('Flight leg needs two different airports.');
    expect(
      planFlightLeg({
        from: { x: 0, y: 0 },
        to: { x: 3, y: 4 },
        range: 10,
        speedTilesPerSec: 0,
        minAirport: 'airstrip',
        fromAirportKind: 'airstrip',
        toAirportKind: 'airstrip',
      }).error,
    ).toBe('Aircraft speed must be positive.');
    expect(
      planFlightLeg({
        from: { x: 0, y: 0 },
        to: { x: 3, y: 4 },
        range: -1,
        speedTilesPerSec: 2,
        minAirport: 'airstrip',
        fromAirportKind: 'airstrip',
        toAirportKind: 'airstrip',
      }).error,
    ).toBe('Aircraft range must be a non-negative number.');
    expect(
      planFlightLeg({
        from: { x: 0.5, y: 0 },
        to: { x: 3, y: 4 },
        range: 10,
        speedTilesPerSec: 2,
        minAirport: 'airstrip',
        fromAirportKind: 'airstrip',
        toAirportKind: 'airstrip',
      }).error,
    ).toBe('Flight endpoints must be tile coordinates.');

    // Phase and position helpers.
    const l = leg;
    expect(flightPhase(-1, l)).toBe('takeoff');
    expect(flightPhase(0, l)).toBe('takeoff');
    expect(flightPhase(l.takeoffTicks - 1, l)).toBe('takeoff');
    expect(flightPhase(l.takeoffTicks, l)).toBe('cruise');
    expect(flightPhase(l.takeoffTicks + l.cruiseTicks - 1, l)).toBe('cruise');
    expect(flightPhase(l.takeoffTicks + l.cruiseTicks, l)).toBe('landing');
    expect(flightPhase(l.ticks - 1, l)).toBe('landing');
    expect(flightPhase(l.ticks, l)).toBe('done');
    expect(flightPhase(l.ticks + 5, l)).toBe('done');
    expect(flightPhase(0, { ok: false, error: 'x', distance: 0, ticks: 0, takeoffTicks: 0, cruiseTicks: 0, landingTicks: 0 })).toBe('done');
    const pos0 = flightPositionAtTick({ x: 0, y: 0 }, { x: 3, y: 4 }, 0, l);
    expect(pos0.phase).toBe('takeoff');
    expect(pos0.progress).toBe(0);
    expect(pos0.x).toBe(0);
    expect(pos0.y).toBe(0);
    const posMid = flightPositionAtTick({ x: 0, y: 0 }, { x: 3, y: 4 }, l.takeoffTicks + Math.floor(l.cruiseTicks / 2), l);
    expect(posMid.phase).toBe('cruise');
    expect(posMid.progress).toBeGreaterThan(0);
    expect(posMid.progress).toBeLessThan(1);
    const posEnd = flightPositionAtTick({ x: 0, y: 0 }, { x: 3, y: 4 }, l.ticks, l);
    expect(posEnd.phase).toBe('done');
    expect(posEnd.progress).toBe(1);
    expect(posEnd.x).toBe(3);
    expect(posEnd.y).toBe(4);
    expect(flightPosition({ x: 0, y: 0 }, { x: 10, y: 0 }, 0.25)).toEqual({ x: 2.5, y: 0 });
    expect(flightPosition({ x: 0, y: 0 }, { x: 10, y: 0 }, 2)).toEqual({ x: 10, y: 0 });
    expect(flightPosition({ x: 0, y: 0 }, { x: 10, y: 0 }, -1)).toEqual({ x: 0, y: 0 });
  });

  test('runway allows one movement at a time and queues extra planes in the air', () => {
    const controller = new AirportRunwayController();
    expect(controller.registerAirport(1, 1)).toBe(true);
    expect(controller.registerAirport(2, 2)).toBe(true);
    expect(controller.registerAirport(0, 1)).toBe(false);
    expect(controller.registerAirport(3, 0)).toBe(false);
    expect(controller.baysOf(1)).toBe(1);
    expect(controller.baysOf(2)).toBe(1);

    expect(controller.requestBay(10, 1)).toBe('enter');
    expect(controller.bayOf(1, 10)).toBe(1);
    expect(controller.requestBay(20, 1)).toBe('wait');
    expect(controller.requestBay(30, 1)).toBe('wait');
    expect(controller.positionOf(20, 1)).toBe(0);
    expect(controller.positionOf(30, 1)).toBe(1);
    expect(controller.positionOf(40, 1)).toBe(-1);
    expect(controller.requestBay(20, 1)).toBe('wait');
    expect(controller.requestBay(10, 1)).toBe('enter');
    expect(controller.occupied(1)).toEqual([10]);
    expect(controller.waiting(1)).toEqual([20, 30]);
    expect(controller.waitingCount(1)).toBe(2);

    // Second airport independent.
    expect(controller.requestBay(50, 2)).toBe('enter');
    expect(controller.requestBay(60, 2)).toBe('wait');

    // Release grants the runway to the next waiting plane.
    expect(controller.releaseBay(10, 1)).toBe(20);
    expect(controller.bayOf(1, 10)).toBe(0);
    expect(controller.occupied(1)).toEqual([20]);
    expect(controller.bayOf(1, 20)).toBe(1);
    expect(controller.waiting(1)).toEqual([30]);
    expect(controller.releaseBay(20, 1)).toBe(30);
    expect(controller.occupied(1)).toEqual([30]);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.releaseBay(30, 1)).toBeNull();
    expect(controller.occupied(1)).toEqual([]);
    expect(controller.releaseBay(99, 1)).toBeNull();
    expect(controller.releaseBay(0, 1)).toBeNull();
    expect(controller.releaseBay(10, 999)).toBeNull();

    // releaseAll across airports.
    expect(controller.requestBay(70, 1)).toBe('enter');
    expect(controller.requestBay(80, 1)).toBe('wait');
    expect(controller.requestBay(90, 2)).toBe('wait');
    expect(controller.releaseAll(70)).toEqual([{ dockId: 1, granted: 80 }]);
    expect(controller.occupied(1)).toEqual([80]);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.waiting(2)).toEqual([60, 90]);
    expect(controller.releaseAll(999)).toEqual([]);
    expect(controller.releaseAll(0)).toEqual([]);

    // abandon removes a waiting plane or releases the runway.
    expect(controller.requestBay(100, 1)).toBe('wait');
    expect(controller.requestBay(110, 1)).toBe('wait');
    controller.abandon(110, 1);
    expect(controller.waiting(1)).toEqual([100]);
    expect(controller.requestBay(120, 1)).toBe('wait');
    expect(controller.waiting(1)).toEqual([100, 120]);
    controller.abandon(120);
    expect(controller.waiting(1)).toEqual([100]);
    controller.abandon(100, 1);
    expect(controller.waiting(1)).toEqual([]);
    expect(controller.occupied(1)).toEqual([80]);
    controller.abandon(80, 1);
    expect(controller.occupied(1)).toEqual([]);
    controller.abandon(0);
    controller.abandon(5, 999);
    expect(controller.waiting(2)).toEqual([60, 90]);

    expect(controller.unregisterAirport === undefined).toBe(true);
    controller.unregisterDock(2);
    expect(controller.baysOf(2)).toBe(0);
    expect(controller.requestBay(50, 2)).toBe('wait');
    controller.clear();
    expect(controller.dockCount).toBe(0);
  });

  test('airport and flight state round trips through JSON', () => {
    const state = flatState(12, 100_000);
    expect(buildAirport(state, 'regional', { x: 0, y: 4 }, { name: 'Regional Field' }).ok).toBe(true);
    const saved = JSON.parse(JSON.stringify(state)) as GameState;
    expect(isAirportsState(saved.airports, 12)).toBe(true);
    expect(isAirportRecord(saved.airports!.airports[0], 12)).toBe(true);
    expect(isAirportsState(saved.airports)).toBe(true);
    expect(isAirportsState(saved.airports, 5)).toBe(false);
    expect(sanitizeAirportsState(saved.airports, 5)?.airports).toEqual([]);
    expect(readAirportsState(saved)?.airports).toHaveLength(1);
    expect(listAirports(saved)).toHaveLength(1);
    expect(getAirportById(saved, 1)?.kind).toBe('regional');
    expect(getAirportAt(saved, 0, 4)?.id).toBe(1);
    expect(removeAirportAt(saved, 0, 4).removed?.id).toBe(1);
    expect(bulldozeAirportAt(saved, 0, 4).error).toBe('No airport on this tile.');
    expect(createAirportsState()).toEqual({ version: 1, airports: [] });
  });
});
