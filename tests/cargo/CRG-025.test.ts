import { describe, expect, test } from 'bun:test';
import { getIndustryType } from '../../src/data/industries';
import { SETTINGS } from '../../src/data/settings';
import { validateGameState } from '../../src/save';
import {
  RATING_WINDOW_TICKS,
  createStationRatingState,
  getStationRatingState,
  recordLiveStationVisit,
  stationRatingForStop,
  stationSupplyMultiplier,
  validateStationRatingSave,
} from '../../src/sim/cargo/rating';
import {
  PROGRESS_PER_BATCH,
  productionRecipesFor,
  progressPerTick,
} from '../../src/sim/cargo/recipes';
import { addVehicle } from '../../src/sim/fleet/state';
import { getVehicleReliability } from '../../src/sim/fleet/service';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import type { Route, RouteOrder } from '../../src/sim/routes/types';
import { Simulation } from '../../src/sim/simulation';
import type { StationState, TileCoord } from '../../src/sim/types';

const SEED = 2026;

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function addRoute(sim: Simulation, name: string, station: StationState): Route {
  const id = sim.state.nextId++;
  const orders: RouteOrder[] = [
    {
      id: sim.state.nextId++,
      stopId: station.id,
      tile: { x: station.tile.x, y: station.tile.y },
      load: 'load',
      status: 'active',
      ghostTicks: 0,
      waitTicks: 0,
      cargoId: null,
    },
  ];
  const route: Route = { id, name, transport: 'truck', orders, groupId: null };
  sim.state.routes.push(route);
  return route;
}

function setupProducerStop(sim: Simulation): { station: StationState; entry: TileCoord } {
  const size = sim.size;
  for (let y = 2; y < size - 1; y++) {
    for (let x = 2; x < size - 1; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      const industry = sim.adjacentIndustry(x, y);
      if (!industry) continue;
      const type = getIndustryType(industry.typeId);
      if (type.kind !== 'producer' || !type.outputCargoId) continue;
      if (!sim.buildStation(x, y, 0).ok) continue;
      const station = sim.stationAt(x, y);
      if (!station || station.industryId === null) continue;
      const entry = { x, y: y - 1 };
      if (!sim.buildRoad(entry.x, entry.y).ok) continue;
      return { station, entry };
    }
  }
  throw new Error('No producer stop spot found');
}

function addLiveTruck(sim: Simulation, route: Route, entry: TileCoord) {
  return addVehicle(
    sim.fleet,
    {
      name: 'Rating Truck',
      transport: 'truck',
      typeId: 'small_truck',
      tile: { x: entry.x, y: entry.y },
      routeId: route.id,
      currentOrder: 0,
      status: 'idle',
    },
    () => sim.state.nextId++,
  );
}

describe('CRG-025 station rating live wiring', () => {
  test('a stop with no visits has rating 0 and 0.5 supply; reliable visits raise it to 100 and 1.5', () => {
    const sim = Simulation.newGame(SEED);
    const stopId = 77;

    // Fresh state is created lazily with no visits.
    const fresh = getStationRatingState(sim.state, stopId);
    expect(fresh).toEqual(createStationRatingState(stopId));
    expect(stationRatingForStop(sim.state, stopId, 0).rating).toBe(0);
    expect(stationRatingForStop(sim.state, stopId, 0).supplyMultiplier).toBe(0.5);
    expect(stationSupplyMultiplier(sim.state, stopId, 0)).toBe(0.5);
    expect(validateStationRatingSave(sim.state.stationRating)).toEqual([]);

    // Regular reliable visits every 2 game days fill the 20-day window.
    const visits = 10;
    for (let i = 0; i < visits; i++) {
      recordLiveStationVisit(sim.state, stopId, i * 2 * SETTINGS.ticksPerDay, 1);
    }
    const lastTick = (visits - 1) * 2 * SETTINGS.ticksPerDay;
    const rated = stationRatingForStop(sim.state, stopId, lastTick);
    expect(rated.visitsInWindow).toBeGreaterThanOrEqual(8);
    expect(rated.rating).toBe(100);
    expect(rated.label).toBe('excellent');
    expect(rated.supplyMultiplier).toBe(1.5);
    expect(stationSupplyMultiplier(sim.state, stopId, lastTick)).toBe(1.5);
    expect(lastTick).toBeLessThan(RATING_WINDOW_TICKS);

    // Saved visits round-trip through the v14 save validator.
    const saved = validateGameState(JSON.parse(JSON.stringify(sim.state)));
    expect(saved).not.toBeNull();
    expect(saved?.stationRating?.stops[String(stopId)]?.visits).toHaveLength(visits);

    // After the whole window passes with no visits, supply falls back to 0.5.
    expect(stationSupplyMultiplier(sim.state, stopId, lastTick + RATING_WINDOW_TICKS)).toBe(0.5);
  });

  test('a live vehicle arrival records its effective reliability at the served stop', () => {
    const sim = Simulation.newGame(SEED);
    sim.state.money = 500_000;
    const { station, entry } = setupProducerStop(sim);
    const route = addRoute(sim, 'Rating line', station);
    const truck = addLiveTruck(sim, route, entry);
    const runtime = sim.state.recipes[station.industryId !== null ? sim.state.industries.find((ind) => ind.id === station.industryId)!.typeId : 'farm'];
    if (runtime) runtime.stock = {};

    let recorded = false;
    for (let i = 0; i < 60 && !recorded; i++) {
      sim.tick();
      recorded = getStationRatingState(sim.state, station.id).visits.length > 0;
    }
    expect(recorded).toBe(true);
    const visit = getStationRatingState(sim.state, station.id).visits[0];
    expect(visit).toBeDefined();
    if (!visit) return;
    expect(visit.reliability).toBeCloseTo(getVehicleReliability(truck, LIVE_VEHICLE_REGISTRY), 10);
    expect(visit.reliability).toBeGreaterThan(0);
    expect(visit.reliability).toBeLessThanOrEqual(1);
  });

  test('live stop supply ticks scale recipe production by the stop rating multiplier', () => {
    const low = Simulation.newGame(SEED);
    low.state.money = 500_000;
    const lowStop = setupProducerStop(low);
    const lowIndustry = low.state.industries.find((ind) => ind.id === lowStop.station.industryId);
    expect(lowIndustry).toBeDefined();
    if (!lowIndustry) return;
    const lowType = lowIndustry.typeId;
    const lowRecipe = productionRecipesFor(lowType)[0];
    expect(lowRecipe).toBeDefined();
    if (!lowRecipe) return;
    const lowRuntime = low.state.recipes[lowType];
    lowRuntime.stock = {};
    for (const recipeId of Object.keys(lowRuntime.progress)) lowRuntime.progress[recipeId] = 0;
    const lowRoute = addRoute(low, 'Low rating line', lowStop.station);
    addLiveTruck(low, lowRoute, lowStop.entry);
    expect(stationSupplyMultiplier(low.state, lowStop.station.id, 0)).toBe(0.5);

    low.tick();
    const lowIncrement = Math.round(progressPerTick(lowRecipe) * 0.5);
    expect(lowIncrement).toBeLessThan(PROGRESS_PER_BATCH);
    expect(lowRuntime.progress[lowRecipe.id]).toBe(lowIncrement);

    const high = Simulation.newGame(SEED);
    high.state.money = 500_000;
    const highStop = setupProducerStop(high);
    const highIndustry = high.state.industries.find((ind) => ind.id === highStop.station.industryId);
    expect(highIndustry).toBeDefined();
    if (!highIndustry) return;
    const highType = highIndustry.typeId;
    expect(highType).toBe(lowType);
    const highRecipe = productionRecipesFor(highType)[0];
    if (!highRecipe) return;
    const highRuntime = high.state.recipes[highType];
    highRuntime.stock = {};
    for (const recipeId of Object.keys(highRuntime.progress)) highRuntime.progress[recipeId] = 0;
    // Eight reliable visits at tick 0 give rating 100 and a 1.5 supply multiplier.
    for (let i = 0; i < 8; i++) recordLiveStationVisit(high.state, highStop.station.id, 0, 1);
    expect(stationSupplyMultiplier(high.state, highStop.station.id, 1)).toBe(1.5);
    const highRoute = addRoute(high, 'High rating line', highStop.station);
    addLiveTruck(high, highRoute, highStop.entry);

    high.tick();
    const highIncrement = Math.round(progressPerTick(highRecipe) * 1.5);
    expect(highIncrement).toBeGreaterThan(lowIncrement);
    expect(highRuntime.progress[highRecipe.id]).toBe(highIncrement % PROGRESS_PER_BATCH);
    const batches = Math.floor(highIncrement / PROGRESS_PER_BATCH);
    if (batches > 0) {
      for (const io of highRecipe.outputs) {
        expect(highRuntime.stock[io.cargoId] ?? 0).toBe(batches * io.amount);
      }
    }
  });
});
