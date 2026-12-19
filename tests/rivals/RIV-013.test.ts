import { describe, expect, test } from 'bun:test';

import { COSTS } from '../../src/data/costs';
import { reconcileCash, validateLedger } from '../../src/sim/economy/ledger';
import type { TransportKind } from '../../src/sim/fleet/types';
import { RAIL_RULES } from '../../src/sim/rail/graph';
import { RAIL_STATION_RULES, getRailTrackTiles } from '../../src/sim/rail/stations';
import {
  createRivalCompany,
  validateRivalCompany,
  type RivalCompanyState,
} from '../../src/sim/rivals/company';
import { buildRivalInfrastructure } from '../../src/sim/rivals/fleet';
import type { PlannedRoute } from '../../src/sim/rivals/planner';
import type { GameState, TileCoord } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

// RIV-013 rival fairness: rival stops, rail track, docks and airports are real world
// records, paid through the rival ledger with the shared build rules and prices. The
// player cash and buildSpend are never touched.

const START_MONEY = 100_000;
const COMPANY_CASH = 50_000;

function makeWorld(
  size: number,
  fill: number,
  points: ReadonlyArray<readonly [number, number, number]> = [],
  nextId = 1,
  money = START_MONEY,
): GameState {
  const heights = new Array<number>(size * size).fill(fill);
  for (const [x, y, height] of points) heights[y * size + x] = height;
  return {
    version: 14,
    seed: 1,
    mapSize: size,
    heights,
    roads: new Array<boolean>(size * size).fill(false),
    money,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId,
    industries: [],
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

// 12x12 land with a 7x7 lake at x=3..9, y=3..9. The ring x=3|9 or y=3|9 is shore depth 0.
function lakeWorld(money = START_MONEY, nextId = 1): GameState {
  const points: Array<readonly [number, number, number]> = [];
  for (let y = 3; y <= 9; y++) {
    for (let x = 3; x <= 9; x++) points.push([x, y, 0]);
  }
  return makeWorld(12, 1, points, nextId, money);
}

interface StopSpec {
  kind: 'truck_stop' | 'rail_station' | 'dock' | 'airport';
  name: string;
  tile: TileCoord;
  tiles?: TileCoord[];
  orientation?: number;
  industryId?: number | null;
  bays?: number;
  routeTile?: TileCoord;
}

function squareTiles(x: number, y: number, size: number): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) tiles.push({ x: x + dx, y: y + dy });
  }
  return tiles;
}

function plannedRoute(
  transport: TransportKind,
  vehicle: { draft: number | null; minStopTier: number | null },
  stops: [StopSpec, StopSpec],
  path: TileCoord[] = [],
): PlannedRoute {
  const toStop = (spec: StopSpec, role: 'pickup' | 'delivery') => ({
    role,
    kind: spec.kind,
    name: spec.name,
    tile: spec.tile,
    orientation: spec.orientation ?? 0,
    tiles: spec.tiles ?? [spec.tile],
    bays: spec.bays ?? 1,
    industryId: spec.industryId ?? null,
    routeTile: spec.routeTile ?? spec.tile,
    buildCost: 0,
    catchmentRadius: 0,
    roadConnected: true,
    servesTarget: true,
  });
  return {
    key: 'lane:test',
    laneKey: 'lane',
    transport,
    cargoId: 'grain',
    source: {},
    destination: {},
    stops: [toStop(stops[0], 'pickup'), toStop(stops[1], 'delivery')],
    vehicle: { draft: vehicle.draft, minStopTier: vehicle.minStopTier },
    path,
    distanceTiles: 1,
    roundTripDistanceTiles: 2,
    loadPerTrip: 1,
    trackTiles: path.length,
    buildCost: 0,
    vehicleCost: 0,
    totalCost: 0,
    availableUnitsPerDay: 0,
    unitsPerDay: 0,
    estimatedRevenuePerDay: 0,
    estimatedRunningCostPerDay: 0,
    estimatedProfitPerDay: 0,
    paybackDays: null,
  } as unknown as PlannedRoute;
}

function newCompany(cash = COMPANY_CASH): RivalCompanyState {
  return createRivalCompany({ id: 2, name: 'Fair Builder', startingCash: cash });
}

describe('RIV-013 rival fairness: infrastructure and real stops', () => {
  test('truck stops are real stations charged through the rival ledger, not the player', () => {
    const world = makeWorld(30, 1, [], 100, 50_000);
    const company = newCompany();
    const plan = plannedRoute(
      'truck',
      { draft: null, minStopTier: null },
      [
        {
          kind: 'truck_stop',
          name: 'Farm Truck Stop',
          tile: { x: 3, y: 9 },
          orientation: 2,
          industryId: 1,
        },
        {
          kind: 'truck_stop',
          name: 'Mill Truck Stop',
          tile: { x: 20, y: 9 },
          orientation: 2,
          industryId: 2,
        },
      ],
    );

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const infra = result.infrastructure;

    // Real world stops with ids from the world counter and the planned tile and industry.
    expect(infra.stops.map((stop) => stop.id)).toEqual([100, 101]);
    expect(world.stations).toEqual([
      { id: 100, tile: { x: 3, y: 9 }, orientation: 2, industryId: 1, waiting: 0 },
      { id: 101, tile: { x: 20, y: 9 }, orientation: 2, industryId: 2, waiting: 0 },
    ]);
    expect(world.nextId).toBe(102);
    // The player pays nothing: money and buildSpend stay as they were.
    expect(world.money).toBe(50_000);
    expect(world.buildSpend).toBe(0);

    // The rival pays the shared truck stop price twice, one station_build entry per stop.
    expect(infra.cost).toBe(COSTS.stationBuild * 2);
    expect(company.cash).toBe(COMPANY_CASH - COSTS.stationBuild * 2);
    const entries = company.ledger.filter((entry) => entry.category === 'station_build');
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.refId)).toEqual([100, 101]);
    for (const entry of entries) {
      expect(entry.amount).toBe(-COSTS.stationBuild);
      expect(entry.note).toBe('Built rival truck stop');
    }
    expect(reconcileCash(company.ledger, COMPANY_CASH, company.cash).balanced).toBe(true);
    expect(validateLedger(company.ledger, company.nextId)).toEqual([]);
    expect(validateRivalCompany(company)).toEqual([]);

    // Rollback removes the world stops and the ledger charges.
    infra.rollback();
    expect(world.stations).toEqual([]);
    expect(world.nextId).toBe(100);
    expect(company.cash).toBe(COMPANY_CASH);
    expect(company.ledger).toEqual([]);
    expect(company.nextId).toBe(1);
  });

  test('a blocked stop fails cleanly and changes nothing', () => {
    const world = makeWorld(30, 1, [], 100, 50_000);
    // A player truck stop already stands on the planned pickup tile.
    world.stations.push({
      id: 7,
      tile: { x: 3, y: 9 },
      orientation: 0,
      industryId: null,
      waiting: 0,
    });
    const company = newCompany();
    const plan = plannedRoute(
      'truck',
      { draft: null, minStopTier: null },
      [
        { kind: 'truck_stop', name: 'Farm Truck Stop', tile: { x: 3, y: 9 } },
        { kind: 'truck_stop', name: 'Mill Truck Stop', tile: { x: 20, y: 9 } },
      ],
    );
    const beforeWorld = JSON.stringify(world);
    const beforeCompany = JSON.stringify(company);

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain('truck stop already stands');
    expect(JSON.stringify(world)).toBe(beforeWorld);
    expect(JSON.stringify(company)).toBe(beforeCompany);
  });

  test('rail stations and rail track are real world records charged to the rival', () => {
    const world = makeWorld(14, 1, [], 50, 50_000);
    const company = newCompany();
    const track: TileCoord[] = [];
    for (let x = 2; x <= 9; x++) track.push({ x, y: 2 });
    const plan = plannedRoute(
      'train',
      { draft: null, minStopTier: null },
      [
        {
          kind: 'rail_station',
          name: 'Farm Rail Station',
          tile: { x: 1, y: 3 },
          tiles: [
            { x: 1, y: 3 },
            { x: 2, y: 3 },
            { x: 3, y: 3 },
          ],
          orientation: 0,
          industryId: 1,
          bays: 1,
          routeTile: { x: 2, y: 2 },
        },
        {
          kind: 'rail_station',
          name: 'Mill Rail Station',
          tile: { x: 8, y: 3 },
          tiles: [
            { x: 8, y: 3 },
            { x: 9, y: 3 },
            { x: 10, y: 3 },
          ],
          orientation: 0,
          industryId: 2,
          bays: 1,
          routeTile: { x: 9, y: 2 },
        },
      ],
      track,
    );

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const infra = result.infrastructure;

    // Real rail stations on the planned platform footprints and real rail track tiles.
    expect(infra.stops.map((stop) => stop.id)).toEqual([50, 51]);
    expect(infra.trackTiles).toBe(track.length);
    const stations = world.railStations?.stations ?? [];
    expect(stations).toHaveLength(2);
    expect(stations.map((station) => station.id)).toEqual([50, 51]);
    expect(stations.map((station) => station.name)).toEqual(['Farm Rail Station', 'Mill Rail Station']);
    expect(stations.map((station) => station.tile)).toEqual([
      { x: 2, y: 3 },
      { x: 9, y: 3 },
    ]);
    expect(stations[0]!.tiles).toEqual([
      { x: 1, y: 3 },
      { x: 2, y: 3 },
      { x: 3, y: 3 },
    ]);
    expect(stations[1]!.tiles).toEqual([
      { x: 8, y: 3 },
      { x: 9, y: 3 },
      { x: 10, y: 3 },
    ]);
    expect(getRailTrackTiles(world)).toHaveLength(track.length);
    // The player pays nothing.
    expect(world.money).toBe(50_000);
    expect(world.buildSpend).toBe(0);

    // Rival pays two stations plus every new track tile through infrastructure_build.
    const trackCost = infra.cost - RAIL_STATION_RULES.baseCost * 2;
    expect(trackCost).toBe(track.length * RAIL_RULES.baseCost);
    expect(infra.cost).toBe(RAIL_STATION_RULES.baseCost * 2 + track.length * RAIL_RULES.baseCost);
    expect(company.cash).toBe(50_000 - infra.cost);
    const entries = company.ledger.filter((entry) => entry.category === 'infrastructure_build');
    expect(entries).toHaveLength(3);
    expect(entries.slice(0, 2).map((entry) => entry.refId)).toEqual([50, 51]);
    expect(entries[0]!.amount).toBe(-RAIL_STATION_RULES.baseCost);
    expect(entries[1]!.amount).toBe(-RAIL_STATION_RULES.baseCost);
    expect(entries[2]!.amount).toBe(-trackCost);
    expect(entries[2]!.note).toBe(`Built ${track.length} rival rail track tiles`);
    expect(reconcileCash(company.ledger, 50_000, company.cash).balanced).toBe(true);
    expect(validateLedger(company.ledger, company.nextId)).toEqual([]);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('a rail plan that cannot build track fails cleanly and changes nothing', () => {
    const world = makeWorld(14, 1, [], 50, 50_000);
    world.heights[2 * 14 + 4] = 0; // a water tile blocks the track line
    const company = newCompany();
    const track: TileCoord[] = [];
    for (let x = 2; x <= 9; x++) track.push({ x, y: 2 });
    const plan = plannedRoute(
      'train',
      { draft: null, minStopTier: null },
      [
        {
          kind: 'rail_station',
          name: 'Farm Rail Station',
          tile: { x: 1, y: 3 },
          tiles: [
            { x: 1, y: 3 },
            { x: 2, y: 3 },
            { x: 3, y: 3 },
          ],
          orientation: 0,
          routeTile: { x: 2, y: 2 },
        },
        {
          kind: 'rail_station',
          name: 'Mill Rail Station',
          tile: { x: 8, y: 3 },
          tiles: [
            { x: 8, y: 3 },
            { x: 9, y: 3 },
            { x: 10, y: 3 },
          ],
          orientation: 0,
          routeTile: { x: 9, y: 2 },
        },
      ],
      track,
    );
    const beforeWorld = JSON.stringify(world);
    const beforeCompany = JSON.stringify(company);

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(world)).toBe(beforeWorld);
    expect(JSON.stringify(company)).toBe(beforeCompany);
  });

  test('docks are real world records charged at the shared dock price', () => {
    const world = lakeWorld(50_000, 20);
    const company = newCompany();
    const plan = plannedRoute(
      'boat',
      { draft: 0, minStopTier: null },
      [
        { kind: 'dock', name: 'Mill Dock', tile: { x: 5, y: 2 }, industryId: 2 },
        { kind: 'dock', name: 'Town Dock', tile: { x: 7, y: 2 }, industryId: null },
      ],
    );

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const infra = result.infrastructure;

    const docks = world.docks?.docks ?? [];
    expect(docks).toHaveLength(2);
    expect(docks.map((dock) => dock.id)).toEqual([20, 21]);
    expect(docks.map((dock) => dock.kind)).toEqual(['river_dock', 'river_dock']);
    expect(docks.map((dock) => dock.name)).toEqual(['Mill Dock', 'Town Dock']);
    expect(docks.map((dock) => dock.tile)).toEqual([
      { x: 5, y: 2 },
      { x: 7, y: 2 },
    ]);
    expect(docks[0]!.bays).toBe(1);
    expect(world.money).toBe(50_000);
    expect(world.buildSpend).toBe(0);

    // River dock price is the shared dock def base cost (3000 in the planner as well).
    expect(infra.cost).toBe(3_000 * 2);
    expect(company.cash).toBe(COMPANY_CASH - 6_000);
    const entries = company.ledger.filter((entry) => entry.category === 'infrastructure_build');
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.refId)).toEqual([20, 21]);
    for (const entry of entries) {
      expect(entry.amount).toBe(-3_000);
      expect(entry.note).toBe('Built rival dock');
    }
    expect(reconcileCash(company.ledger, COMPANY_CASH, company.cash).balanced).toBe(true);
    expect(validateRivalCompany(company)).toEqual([]);
  });

  test('a dock without water access fails cleanly and changes nothing', () => {
    // Dry land: a river dock needs water next to its footprint.
    const world = makeWorld(12, 1, [], 20, 50_000);
    const company = newCompany();
    const plan = plannedRoute(
      'boat',
      { draft: 0, minStopTier: null },
      [
        { kind: 'dock', name: 'Mill Dock', tile: { x: 5, y: 2 } },
        { kind: 'dock', name: 'Town Dock', tile: { x: 7, y: 2 } },
      ],
    );
    const beforeWorld = JSON.stringify(world);
    const beforeCompany = JSON.stringify(company);
    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(world)).toBe(beforeWorld);
    expect(JSON.stringify(company)).toBe(beforeCompany);
  });

  test('airports are real world records charged at the shared airport price', () => {
    const world = makeWorld(16, 1, [], 30, 60_000);
    const company = newCompany();
    const plan = plannedRoute(
      'plane',
      { draft: null, minStopTier: 0 },
      [
        {
          kind: 'airport',
          name: 'Farm Airport',
          tile: { x: 1, y: 1 },
          tiles: squareTiles(1, 1, 3),
          bays: 1,
          industryId: 1,
        },
        {
          kind: 'airport',
          name: 'Mill Airport',
          tile: { x: 8, y: 1 },
          tiles: squareTiles(8, 1, 3),
          bays: 1,
          industryId: 2,
        },
      ],
    );

    const result = buildRivalInfrastructure(world, company, plan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const infra = result.infrastructure;

    const airports = world.airports?.airports ?? [];
    expect(airports).toHaveLength(2);
    expect(airports.map((airport) => airport.id)).toEqual([30, 31]);
    expect(airports.map((airport) => airport.kind)).toEqual(['airstrip', 'airstrip']);
    expect(airports.map((airport) => airport.name)).toEqual(['Farm Airport', 'Mill Airport']);
    expect(airports[0]!.tiles).toEqual(squareTiles(1, 1, 3));
    expect(airports[1]!.tiles).toEqual(squareTiles(8, 1, 3));
    expect(airports[0]!.bays).toBe(1);
    expect(world.money).toBe(60_000);
    expect(world.buildSpend).toBe(0);

    // Airstrip price is the shared airport def base cost (6000 in the planner as well).
    expect(infra.cost).toBe(6_000 * 2);
    expect(company.cash).toBe(COMPANY_CASH - 12_000);
    const entries = company.ledger.filter((entry) => entry.category === 'infrastructure_build');
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.refId)).toEqual([30, 31]);
    for (const entry of entries) {
      expect(entry.amount).toBe(-6_000);
      expect(entry.note).toBe('Built rival airport');
    }
    expect(reconcileCash(company.ledger, COMPANY_CASH, company.cash).balanced).toBe(true);
    expect(validateLedger(company.ledger, company.nextId)).toEqual([]);
    expect(validateRivalCompany(company)).toEqual([]);
  });
});
