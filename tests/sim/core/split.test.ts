import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SETTINGS } from '../../../src/data/settings';
import * as queries from '../../../src/sim/core/queries';
import { createNewGameState, createSimContext } from '../../../src/sim/core/state';
import * as systems from '../../../src/sim/core/systems';
import { tick } from '../../../src/sim/core/tick';
import { SAVE_VERSION, Simulation } from '../../../src/sim/simulation';
import type { ActionResult, TileCoord } from '../../../src/sim/types';

const SEED = 4815;
const ROOT = path.resolve(import.meta.dir, '../../..');

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

function findFreeRun(sim: Simulation, length: number): TileCoord[] {
  for (let y = 0; y < sim.size; y++) {
    for (let x = 0; x + length <= sim.size; x++) {
      const tiles: TileCoord[] = [];
      let ok = true;
      for (let k = 0; k < length; k++) {
        if (!isFreeLand(sim, x + k, y)) {
          ok = false;
          break;
        }
        tiles.push({ x: x + k, y });
      }
      if (ok) return tiles;
    }
  }
  throw new Error('No free land run found');
}

function findSpotWithNorth(sim: Simulation, skip?: TileCoord): { tile: TileCoord; north: TileCoord } {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (skip && skip.x === x && skip.y === y) continue;
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      return { tile: { x, y }, north: { x, y: y - 1 } };
    }
  }
  throw new Error('No free spot found');
}

function findStopSpot(sim: Simulation): { stationTile: TileCoord; entryTile: TileCoord } {
  for (let y = 1; y < sim.size; y++) {
    for (let x = 0; x < sim.size; x++) {
      if (!isFreeLand(sim, x, y) || !isFreeLand(sim, x, y - 1)) continue;
      if (!sim.adjacentIndustry(x, y)) continue;
      return { stationTile: { x, y }, entryTile: { x, y: y - 1 } };
    }
  }
  throw new Error('No stop spot found');
}

describe('FND-003 simulation core split', () => {
  test('simulation.ts is a thin facade over the focused modules under src/sim/core', () => {
    for (const name of ['state.ts', 'queries.ts', 'systems.ts', 'tick.ts']) {
      expect(existsSync(path.join(ROOT, 'src/sim/core', name))).toBe(true);
    }
    const facade = readFileSync(path.join(ROOT, 'src/sim/simulation.ts'), 'utf8');
    expect(facade.split('\n').length).toBeLessThan(400);
    // Rule implementations and data lookups live in the core modules, not in the facade.
    for (const pattern of [
      '../data/costs',
      '../data/cargoTypes',
      '../data/industries',
      '../data/truckTypes',
      './pathfinding',
      './industryGen',
      './terrain',
      './townGen',
    ]) {
      expect(facade).not.toContain(pattern);
    }
  });

  test('newGame, queries and tick match the direct core modules for a seed', () => {
    expect(SAVE_VERSION).toBe(12);
    const sim = Simulation.newGame(SEED);
    const state = createNewGameState(SEED);
    expect(state).toEqual(sim.state);
    expect(state.version).toBe(SAVE_VERSION);

    const ctx = createSimContext(state);
    expect(sim.size).toBe(queries.getSize(ctx));
    expect(sim.size).toBe(SETTINGS.mapSize);
    expect(sim.inBounds(0, 0)).toBe(queries.inBounds(ctx, 0, 0));
    expect(sim.index(3, 2)).toBe(queries.indexOf(ctx, 3, 2));
    const water = sim.state.heights.findIndex((h) => h === 0);
    expect(sim.isWater(water % sim.size, (water / sim.size) | 0)).toBe(true);
    expect(sim.describeTile(0, 0)).toBe(queries.describeTile(ctx, 0, 0));

    for (let k = 0; k < 45; k++) {
      sim.tick();
      tick(ctx);
    }
    expect(state).toEqual(sim.state);
    expect(sim.state.day).toBe(2);
    expect(sim.state.tickInDay).toBe(5);
  });

  test('core systems and the facade produce the same road and version state', () => {
    const sim = Simulation.newGame(SEED);
    const state = createNewGameState(SEED);
    const ctx = createSimContext(state);
    const run = findFreeRun(sim, 4);
    const from = run[0];
    const to = run[run.length - 1];

    expect(systems.buildRoadLine(ctx, from, to).ok).toBe(true);
    expect(sim.buildRoadLine(from, to).ok).toBe(true);
    expect(state).toEqual(sim.state);
    expect(ctx.roadVersion).toBe(sim.roadVersion);
    expect(ctx.graphVersion).toBe(sim.graphVersion);
    expect(queries.hasRoad(ctx, to.x, to.y)).toBe(true);
    expect(sim.componentAt(to.x, to.y)).toBe(queries.componentAt(ctx, to.x, to.y));
    expect(sim.roadLineTiles(from, to)).toEqual(systems.roadLineTiles(from, to));

    expect(systems.removeRoadLine(ctx, from, to).ok).toBe(true);
    expect(sim.removeRoadLine(from, to).ok).toBe(true);
    expect(state).toEqual(sim.state);
    expect(sim.hasRoad(to.x, to.y)).toBe(false);
  });

  test('depot, station, truck, order and bulldoze actions match between core systems and facade', () => {
    const sim = Simulation.newGame(SEED);
    const state = createNewGameState(SEED);
    const ctx = createSimContext(state);
    const expectSame = (): void => {
      expect(state).toEqual(sim.state);
      expect(ctx.roadVersion).toBe(sim.roadVersion);
      expect(ctx.structureVersion).toBe(sim.structureVersion);
      expect(ctx.graphVersion).toBe(sim.graphVersion);
    };
    const both = (core: () => ActionResult, facade: () => ActionResult): ActionResult => {
      const a = core();
      const b = facade();
      expect(b).toEqual(a);
      expectSame();
      return a;
    };

    // Connected depot.
    const depotSpot = findSpotWithNorth(sim);
    expect(both(
      () => systems.buildRoad(ctx, depotSpot.north.x, depotSpot.north.y),
      () => sim.buildRoad(depotSpot.north.x, depotSpot.north.y),
    ).ok).toBe(true);
    const depotSpotTile = { x: depotSpot.tile.x, y: depotSpot.tile.y };
    expect(both(
      () => systems.buildDepot(ctx, depotSpotTile.x, depotSpotTile.y, 0),
      () => sim.buildDepot(depotSpotTile.x, depotSpotTile.y, 0),
    ).ok).toBe(true);
    const depot = queries.depotAt(ctx, depotSpotTile.x, depotSpotTile.y);
    expect(depot).not.toBeNull();
    if (!depot) return;
    expect(sim.isDepotActive(depot)).toBe(true);

    // Stop next to an industry, its entry road, a truck and two orders.
    const stop = findStopSpot(sim);
    expect(both(
      () => systems.buildStation(ctx, stop.stationTile.x, stop.stationTile.y, 0),
      () => sim.buildStation(stop.stationTile.x, stop.stationTile.y, 0),
    ).ok).toBe(true);
    expect(both(
      () => systems.buildRoad(ctx, stop.entryTile.x, stop.entryTile.y),
      () => sim.buildRoad(stop.entryTile.x, stop.entryTile.y),
    ).ok).toBe(true);
    expect(both(
      () => systems.buyTruck(ctx, stop.entryTile.x, stop.entryTile.y),
      () => sim.buyTruck(stop.entryTile.x, stop.entryTile.y),
    ).ok).toBe(true);
    expect(both(
      () => systems.addOrderAt(ctx, stop.stationTile.x, stop.stationTile.y),
      () => sim.addOrderAt(stop.stationTile.x, stop.stationTile.y),
    ).ok).toBe(true);
    expect(both(
      () => systems.addOrderAt(ctx, stop.entryTile.x, stop.entryTile.y),
      () => sim.addOrderAt(stop.entryTile.x, stop.entryTile.y),
    ).ok).toBe(true);
    expect(both(
      () => systems.toggleOrderLoad(ctx, 0),
      () => sim.toggleOrderLoad(0),
    ).ok).toBe(true);
    expect(both(
      () => systems.setOrderLoad(ctx, 1, 'full'),
      () => sim.setOrderLoad(1, 'full'),
    ).ok).toBe(true);
    expect(both(
      () => systems.moveOrder(ctx, 0, 1),
      () => sim.moveOrder(0, 1),
    ).ok).toBe(true);

    // Bulldozing the stop turns its orders into ghosts; a tick counts the grace time down.
    expect(both(
      () => systems.bulldoze(ctx, stop.stationTile.x, stop.stationTile.y),
      () => sim.bulldoze(stop.stationTile.x, stop.stationTile.y),
    ).ok).toBe(true);
    expect(sim.state.truck?.orders.every((o) => o.status === 'ghost')).toBe(true);
    sim.tick();
    tick(ctx);
    expectSame();
    expect(sim.state.truck?.orders[0].ghostTicks).toBe(SETTINGS.ghostGraceTicks - 1);

    // Rebuilding the stop takes the ghost orders back.
    expect(both(
      () => systems.buildStation(ctx, stop.stationTile.x, stop.stationTile.y, 0),
      () => sim.buildStation(stop.stationTile.x, stop.stationTile.y, 0),
    ).ok).toBe(true);
    expect(sim.state.truck?.orders.every((o) => o.status === 'active')).toBe(true);
    expect(both(
      () => systems.removeOrder(ctx, 0),
      () => sim.removeOrder(0),
    ).ok).toBe(true);
    systems.clearOrders(ctx);
    sim.clearOrders();
    expectSame();
    expect(both(
      () => systems.bulldoze(ctx, depotSpotTile.x, depotSpotTile.y),
      () => sim.bulldoze(depotSpotTile.x, depotSpotTile.y),
    ).ok).toBe(true);
    expect(sim.depotAt(depotSpotTile.x, depotSpotTile.y)).toBeNull();
  });
});
