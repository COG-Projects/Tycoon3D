import { describe, expect, test } from 'bun:test';
import { COSTS } from '../../src/data/costs';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';

const SEED = 7031;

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

function findFreeTile(sim: Simulation): TileCoord {
  return findFreeRun(sim, 1)[0];
}

describe('Simulation roads', () => {
  test('builds a straight road line, charges money and bumps change versions', () => {
    const sim = Simulation.newGame(SEED);
    const run = findFreeRun(sim, 5);
    const from = run[0];
    const to = run[run.length - 1];
    const moneyBefore = sim.state.money;
    const roadsBefore = sim.roadVersion;
    const graphBefore = sim.graphVersion;

    const plan = sim.checkRoadLine(from, to, 'build');
    expect(plan.ok).toBe(true);
    expect(plan.tiles).toEqual(run);
    expect(plan.cost).toBe(5 * COSTS.roadPerTile);

    const result = sim.buildRoadLine(from, to);
    expect(result.ok).toBe(true);
    expect(sim.state.money).toBe(moneyBefore - plan.cost);
    expect(sim.state.buildSpend).toBe(plan.cost);
    for (const t of run) expect(sim.hasRoad(t.x, t.y)).toBe(true);
    expect(sim.roadVersion).toBeGreaterThan(roadsBefore);
    expect(sim.graphVersion).toBeGreaterThan(graphBefore);
  });

  test('road lines lock to the stronger axis', () => {
    const sim = Simulation.newGame(SEED);
    expect(sim.roadLineTiles({ x: 10, y: 10 }, { x: 13, y: 11 })).toEqual([
      { x: 10, y: 10 },
      { x: 11, y: 10 },
      { x: 12, y: 10 },
      { x: 13, y: 10 },
    ]);
    expect(sim.roadLineTiles({ x: 10, y: 10 }, { x: 10, y: 13 })).toEqual([
      { x: 10, y: 10 },
      { x: 10, y: 11 },
      { x: 10, y: 12 },
      { x: 10, y: 13 },
    ]);
    // A tie on the axes goes horizontal. Reversed directions walk back toward the target.
    expect(sim.roadLineTiles({ x: 5, y: 5 }, { x: 3, y: 3 })).toEqual([
      { x: 5, y: 5 },
      { x: 4, y: 5 },
      { x: 3, y: 5 },
    ]);
    expect(sim.roadLineTiles({ x: 4, y: 4 }, { x: 3, y: 2 }).length).toBe(3);
  });

  test('rejects roads on water, buildings, industries, existing roads and the map edge', () => {
    const sim = Simulation.newGame(SEED);
    const water = sim.state.heights.findIndex((h) => h === 0);
    expect(sim.checkRoad(water % sim.size, (water / sim.size) | 0).ok).toBe(false);
    expect(sim.buildRoad(water % sim.size, (water / sim.size) | 0).ok).toBe(false);

    expect(sim.checkRoad(-1, 0).error).toBe('Outside the map.');
    expect(sim.checkRoad(sim.size, 0).error).toBe('Outside the map.');

    const townTile = sim.state.towns[0].buildings[0].tile;
    const townCheck = sim.checkRoad(townTile.x, townTile.y);
    expect(townCheck.ok).toBe(false);
    expect(townCheck.error).toContain('town building');
    expect(sim.buildRoad(townTile.x, townTile.y).ok).toBe(false);

    const indTile = sim.state.industries[0].tiles[0];
    const indCheck = sim.checkRoad(indTile.x, indTile.y);
    expect(indCheck.ok).toBe(false);
    expect(indCheck.error).toContain('industry');
    expect(sim.buildRoad(indTile.x, indTile.y).ok).toBe(false);

    const tile = findFreeTile(sim);
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(true);
    const again = sim.checkRoad(tile.x, tile.y);
    expect(again.ok).toBe(false);
    expect(again.error).toBe('There is already a road here.');
    // A failed build does not charge the player.
    const money = sim.state.money;
    expect(sim.buildRoad(tile.x, tile.y).ok).toBe(false);
    expect(sim.state.money).toBe(money);
  });

  test('rejects road lines the player cannot afford', () => {
    const sim = Simulation.newGame(SEED);
    const run = findFreeRun(sim, 3);
    sim.state.money = COSTS.roadPerTile - 1;
    const single = sim.checkRoad(run[0].x, run[0].y);
    expect(single.ok).toBe(false);
    expect(single.error).toBe('Not enough money for a road tile.');

    // Enough for one tile, but not for the whole three-tile line.
    sim.state.money = COSTS.roadPerTile;
    const plan = sim.checkRoadLine(run[0], run[run.length - 1], 'build');
    expect(plan.ok).toBe(false);
    expect(plan.error).toBe('Not enough money for this road.');
    expect(plan.cost).toBe(3 * COSTS.roadPerTile);

    const result = sim.buildRoadLine(run[0], run[run.length - 1]);
    expect(result.ok).toBe(false);
    for (const t of run) expect(sim.hasRoad(t.x, t.y)).toBe(false);
    expect(sim.state.money).toBe(COSTS.roadPerTile);
    expect(sim.state.buildSpend).toBe(0);
  });

  test('removes roads without a refund and reports empty lines', () => {
    const sim = Simulation.newGame(SEED);
    const run = findFreeRun(sim, 3);
    expect(sim.buildRoadLine(run[0], run[2]).ok).toBe(true);
    const money = sim.state.money;
    const spend = sim.state.buildSpend;
    const roadsBefore = sim.roadVersion;

    const removal = sim.removeRoadLine(run[0], run[2]);
    expect(removal.ok).toBe(true);
    for (const t of run) expect(sim.hasRoad(t.x, t.y)).toBe(false);
    expect(sim.state.money).toBe(money);
    expect(sim.state.buildSpend).toBe(spend);
    expect(sim.roadVersion).toBeGreaterThan(roadsBefore);

    const empty = sim.removeRoadLine(run[0], run[2]);
    expect(empty.ok).toBe(false);
    expect(empty.error).toBe('No road to remove on this line.');
  });

  test('single tile build, remove and bulldoze work together', () => {
    const sim = Simulation.newGame(SEED);
    const a = findFreeTile(sim);
    const moneyBefore = sim.state.money;
    expect(sim.buildRoad(a.x, a.y).ok).toBe(true);
    expect(sim.hasRoad(a.x, a.y)).toBe(true);
    expect(sim.state.money).toBe(moneyBefore - COSTS.roadPerTile);
    expect(sim.removeRoad(a.x, a.y).ok).toBe(true);
    expect(sim.hasRoad(a.x, a.y)).toBe(false);
    expect(sim.removeRoad(a.x, a.y).ok).toBe(false);

    const b = findFreeTile(sim);
    expect(sim.buildRoad(b.x, b.y).ok).toBe(true);
    expect(sim.bulldoze(b.x, b.y).ok).toBe(true);
    expect(sim.hasRoad(b.x, b.y)).toBe(false);

    expect(sim.bulldoze(b.x, b.y).ok).toBe(false);
    expect(sim.bulldoze(-1, 0).ok).toBe(false);

    const townTile = sim.state.towns[0].buildings[0].tile;
    const townBulldoze = sim.bulldoze(townTile.x, townTile.y);
    expect(townBulldoze.ok).toBe(false);
    expect(townBulldoze.error).toBe('Town buildings cannot be bulldozed.');
  });
});
