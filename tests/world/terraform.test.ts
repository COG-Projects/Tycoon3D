import { describe, expect, test } from 'bun:test';
import { Simulation } from '../../src/sim/simulation';
import type { TileCoord } from '../../src/sim/types';
import {
  TERRAFORM_RULES,
  previewLevel,
  previewLower,
  previewRaise,
  terraformLevel,
  terraformLower,
  terraformRaise,
} from '../../src/sim/world/actions';
import {
  applyTerraformPreview,
  type TerraformHost,
  type TerraformPreview,
  type TerraformState,
} from '../../src/sim/world/terraform';

interface HostOptions {
  heights?: number[];
  roads?: TileCoord[];
  money?: number;
  industries?: { tiles: TileCoord[] }[];
  towns?: { tile: TileCoord; buildings: { tile: TileCoord }[] }[];
  depots?: { tile: TileCoord }[];
  stations?: { tile: TileCoord }[];
}

function makeHost(size: number, flatHeight = 1, options: HostOptions = {}): TerraformHost {
  const heights = options.heights ?? new Array<number>(size * size).fill(flatHeight);
  const roads = new Array<boolean>(size * size).fill(false);
  for (const tile of options.roads ?? []) roads[tile.y * size + tile.x] = true;
  const state: TerraformState = {
    mapSize: size,
    heights,
    roads,
    money: options.money ?? 10_000,
    industries: options.industries ?? [],
    towns: options.towns ?? [],
    depots: options.depots ?? [],
    stations: options.stations ?? [],
  };
  return { state, roadVersion: 0, graphVersion: 0 };
}

function tileIndex(host: TerraformHost, x: number, y: number): number {
  return y * host.state.mapSize + x;
}

function heightAt(host: TerraformHost, x: number, y: number): number {
  return host.state.heights[tileIndex(host, x, y)]!;
}

function setHeight(host: TerraformHost, x: number, y: number, height: number): void {
  host.state.heights[tileIndex(host, x, y)] = height;
}

function hasRoad(host: TerraformHost, x: number, y: number): boolean {
  return host.state.roads[tileIndex(host, x, y)] === true;
}

describe('WLD-008 terraforming tools', () => {
  test('raise, lower and level preview exact costs and charge the previewed amount', () => {
    expect(TERRAFORM_RULES).toEqual({
      minHeight: 0,
      maxHeight: 6,
      raiseCostPerStep: 80,
      lowerCostPerStep: 60,
      levelBaseCost: 40,
      levelCostPerStep: 50,
    });
    expect(Object.isFrozen(TERRAFORM_RULES)).toBe(true);

    const host = makeHost(3, 1, { money: 1000 });
    expect(host.state.money).toBe(1000);

    // Raise preview: 1 -> 2 costs one raise step.
    const raise = previewRaise(host, 1, 1);
    expect(raise.ok).toBe(true);
    expect(raise.action).toBe('raise');
    expect(raise.x).toBe(1);
    expect(raise.y).toBe(1);
    expect(raise.fromHeight).toBe(1);
    expect(raise.toHeight).toBe(2);
    expect(raise.delta).toBe(1);
    expect(raise.cost).toBe(TERRAFORM_RULES.raiseCostPerStep);
    expect(raise.cost).toBe(80);
    expect(raise.removedRoads).toEqual([]);
    expect(raise.roadEffect).toBe('none');
    expect(Object.isFrozen(raise)).toBe(true);
    expect(Object.isFrozen(raise.removedRoads)).toBe(true);
    // Preview alone changes nothing.
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(1000);
    expect(host.roadVersion).toBe(0);
    expect(host.graphVersion).toBe(0);

    const raised = terraformRaise(host, 1, 1);
    expect(raised).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(2);
    expect(host.state.money).toBe(920);
    expect(host.roadVersion).toBe(1);
    expect(host.graphVersion).toBe(1);
    expect(Object.isFrozen(raised)).toBe(true);
    expect(Object.isFrozen(raised.removedRoads)).toBe(true);

    // Lower preview: 2 -> 1 costs one lower step.
    const lower = previewLower(host, 1, 1);
    expect(lower.ok).toBe(true);
    expect(lower.action).toBe('lower');
    expect(lower.fromHeight).toBe(2);
    expect(lower.toHeight).toBe(1);
    expect(lower.delta).toBe(-1);
    expect(lower.cost).toBe(60);
    expect(lower.removedRoads).toEqual([]);
    expect(lower.roadEffect).toBe('none');
    const lowered = terraformLower(host, 1, 1);
    expect(lowered).toEqual({ ok: true, cost: 60, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(860);
    expect(host.roadVersion).toBe(2);
    expect(host.graphVersion).toBe(2);

    // Level up: base cost plus cost per height step (1 -> 3 = 40 + 2 * 50).
    const levelUp = previewLevel(host, 1, 1, 3);
    expect(levelUp.ok).toBe(true);
    expect(levelUp.action).toBe('level');
    expect(levelUp.fromHeight).toBe(1);
    expect(levelUp.toHeight).toBe(3);
    expect(levelUp.delta).toBe(2);
    expect(levelUp.cost).toBe(
      TERRAFORM_RULES.levelBaseCost + 2 * TERRAFORM_RULES.levelCostPerStep,
    );
    expect(levelUp.cost).toBe(140);
    const leveledUp = terraformLevel(host, 1, 1, 3);
    expect(leveledUp).toEqual({ ok: true, cost: 140, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(3);
    expect(host.state.money).toBe(720);
    expect(host.roadVersion).toBe(3);
    expect(host.graphVersion).toBe(3);

    // Level down uses the same absolute delta cost.
    const levelDown = previewLevel(host, 1, 1, 1);
    expect(levelDown.ok).toBe(true);
    expect(levelDown.fromHeight).toBe(3);
    expect(levelDown.toHeight).toBe(1);
    expect(levelDown.delta).toBe(-2);
    expect(levelDown.cost).toBe(140);
    const leveledDown = terraformLevel(host, 1, 1, 1);
    expect(leveledDown).toEqual({ ok: true, cost: 140, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(580);
    expect(host.roadVersion).toBe(4);
    expect(host.graphVersion).toBe(4);

    // Level to water is allowed on free land, and the water tile can be raised back.
    const levelWater = previewLevel(host, 1, 1, 0);
    expect(levelWater.ok).toBe(true);
    expect(levelWater.fromHeight).toBe(1);
    expect(levelWater.toHeight).toBe(0);
    expect(levelWater.delta).toBe(-1);
    expect(levelWater.cost).toBe(90);
    expect(terraformLevel(host, 1, 1, 0)).toEqual({ ok: true, cost: 90, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(0);
    expect(host.state.money).toBe(490);
    expect(previewLower(host, 1, 1).ok).toBe(false);
    const reclaim = previewRaise(host, 1, 1);
    expect(reclaim.ok).toBe(true);
    expect(reclaim.fromHeight).toBe(0);
    expect(reclaim.toHeight).toBe(1);
    expect(reclaim.cost).toBe(TERRAFORM_RULES.raiseCostPerStep);
    expect(terraformRaise(host, 1, 1)).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(410);
    expect(host.roadVersion).toBe(6);
    expect(host.graphVersion).toBe(6);
  });

  test('rejects bad heights, bad coordinates, no-op levels, money shortages and stale plans without mutation', () => {
    const host = makeHost(3, 1, { money: 10_000 });
    setHeight(host, 0, 0, 6);
    const atMax = previewRaise(host, 0, 0);
    expect(atMax.ok).toBe(false);
    expect(atMax.error).toBe('Tile is already at the maximum height.');
    expect(atMax.cost).toBe(0);
    expect(atMax.removedRoads).toEqual([]);
    expect(applyTerraformPreview(host, atMax)).toEqual({
      ok: false,
      error: 'Tile is already at the maximum height.',
    });
    expect(heightAt(host, 0, 0)).toBe(6);

    setHeight(host, 2, 2, 0);
    const lowest = previewLower(host, 2, 2);
    expect(lowest.ok).toBe(false);
    expect(lowest.error).toBe('Tile is already at the lowest height.');
    expect(terraformLower(host, 2, 2)).toEqual({
      ok: false,
      error: 'Tile is already at the lowest height.',
    });
    expect(heightAt(host, 2, 2)).toBe(0);
    expect(hasRoad(host, 2, 2)).toBe(false);

    const same = previewLevel(host, 1, 1, 1);
    expect(same.ok).toBe(false);
    expect(same.error).toBe('Tile is already at this height.');
    expect(terraformLevel(host, 1, 1, 1).ok).toBe(false);
    expect(heightAt(host, 1, 1)).toBe(1);

    for (const badTarget of [-1, 7, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const bad = previewLevel(host, 1, 1, badTarget);
      expect(bad.ok).toBe(false);
      expect(bad.error).toBe('Target height must be a whole number from 0 to 6.');
      expect(bad.cost).toBe(0);
      expect(terraformLevel(host, 1, 1, badTarget).ok).toBe(false);
    }

    for (const [x, y] of [
      [-1, 0],
      [3, 0],
      [0, -1],
      [0, 3],
      [0.5, 1],
      [1, Number.NaN],
    ] as const) {
      const outside = previewRaise(host, x, y);
      expect(outside.ok).toBe(false);
      expect(outside.error).toBe('Outside the map.');
      expect(outside.cost).toBe(0);
      expect(terraformRaise(host, x, y)).toEqual({ ok: false, error: 'Outside the map.' });
    }

    // No rejected preview above touched state, money or versions.
    expect(host.state.money).toBe(10_000);
    expect(host.roadVersion).toBe(0);
    expect(host.graphVersion).toBe(0);
    expect(heightAt(host, 1, 1)).toBe(1);

    // A plan commits once; applying the same stale preview again is rejected.
    const plan = previewRaise(host, 1, 1);
    expect(plan.ok).toBe(true);
    const first = applyTerraformPreview(host, plan);
    expect(first).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(2);
    expect(host.state.money).toBe(9920);
    expect(host.roadVersion).toBe(1);
    expect(host.graphVersion).toBe(1);
    const replay = applyTerraformPreview(host, plan);
    expect(replay).toEqual({ ok: false, error: 'Terraform plan is stale.' });
    expect(heightAt(host, 1, 1)).toBe(2);
    expect(host.state.money).toBe(9920);
    expect(host.roadVersion).toBe(1);
    expect(host.graphVersion).toBe(1);
    expect(applyTerraformPreview(host, null)).toEqual({
      ok: false,
      error: 'Terraform plan is not valid.',
    });
    expect(applyTerraformPreview(host, { ...plan, ok: false, error: 'Blocked.' })).toEqual({
      ok: false,
      error: 'Blocked.',
    });

    // Not enough money: the preview reports the cost and blocks the action.
    const poor = makeHost(3, 1, { money: 50 });
    const tooCostly = previewRaise(poor, 1, 1);
    expect(tooCostly.ok).toBe(false);
    expect(tooCostly.error).toBe('Not enough money for terraforming.');
    expect(tooCostly.cost).toBe(80);
    expect(tooCostly.fromHeight).toBe(1);
    expect(tooCostly.toHeight).toBe(2);
    expect(tooCostly.removedRoads).toEqual([]);
    expect(terraformRaise(poor, 1, 1)).toEqual({
      ok: false,
      error: 'Not enough money for terraforming.',
    });
    expect(heightAt(poor, 1, 1)).toBe(1);
    expect(poor.state.money).toBe(50);
    expect(poor.roadVersion).toBe(0);
    expect(poor.graphVersion).toBe(0);
    const poorLevel = previewLevel(poor, 1, 1, 3);
    expect(poorLevel.ok).toBe(false);
    expect(poorLevel.error).toBe('Not enough money for terraforming.');
    expect(poorLevel.cost).toBe(140);
    expect(terraformLevel(poor, 1, 1, 3).ok).toBe(false);
    expect(heightAt(poor, 1, 1)).toBe(1);

    // Broken state shape rejects safely.
    const broken = makeHost(3, 1);
    broken.state.heights.pop();
    const invalid = previewRaise(broken, 1, 1);
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toBe('Invalid terrain state.');
    expect(terraformRaise(broken, 1, 1)).toEqual({ ok: false, error: 'Invalid terrain state.' });
  });

  test('roads stay when valid and unsafe roads are removed safely with the action', () => {
    const keptHost = makeHost(4, 1, {
      roads: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
        { x: 3, y: 3 },
      ],
    });
    // Raising (1,1) to 2 makes a one-step ramp to the road at (2,1): grade 1 is allowed.
    const ramp = previewRaise(keptHost, 1, 1);
    expect(ramp.ok).toBe(true);
    expect(ramp.fromHeight).toBe(1);
    expect(ramp.toHeight).toBe(2);
    expect(ramp.removedRoads).toEqual([]);
    expect(ramp.roadEffect).toBe('kept');
    expect(ramp.cost).toBe(80);
    const rampResult = terraformRaise(keptHost, 1, 1);
    expect(rampResult).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(keptHost, 1, 1)).toBe(2);
    expect(hasRoad(keptHost, 1, 1)).toBe(true);
    expect(hasRoad(keptHost, 2, 1)).toBe(true);
    expect(hasRoad(keptHost, 3, 3)).toBe(true);
    expect(keptHost.roadVersion).toBe(1);
    expect(keptHost.graphVersion).toBe(1);
    expect(keptHost.state.money).toBe(9920);

    // Raising (1,1) to 3 makes both adjacent road tiles too steep (grade 2 > road max 1):
    // both roads are removed in the same commit; the far road at (3,3) stays.
    const steep = previewRaise(keptHost, 1, 1);
    expect(steep.ok).toBe(true);
    expect(steep.fromHeight).toBe(2);
    expect(steep.toHeight).toBe(3);
    expect(steep.removedRoads).toEqual([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ]);
    expect(steep.roadEffect).toBe('removed');
    expect(keptHost.state.roads[tileIndex(keptHost, 1, 1)]).toBe(true);
    const steepResult = terraformRaise(keptHost, 1, 1);
    expect(steepResult).toEqual({
      ok: true,
      cost: 80,
      removedRoads: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
    });
    expect(heightAt(keptHost, 1, 1)).toBe(3);
    expect(hasRoad(keptHost, 1, 1)).toBe(false);
    expect(hasRoad(keptHost, 2, 1)).toBe(false);
    expect(hasRoad(keptHost, 3, 3)).toBe(true);
    expect(keptHost.state.money).toBe(9840);
    expect(keptHost.roadVersion).toBe(2);
    expect(keptHost.graphVersion).toBe(2);
    expect(Object.isFrozen(steepResult.removedRoads)).toBe(true);

    // Lowering a road tile into water removes that road; a neighbor road on low land stays
    // because the one-step shoreline grade is still within the road limit.
    const shoreHost = makeHost(4, 1, {
      roads: [
        { x: 1, y: 1 },
        { x: 2, y: 1 },
      ],
    });
    const shore = previewLower(shoreHost, 1, 1);
    expect(shore.ok).toBe(true);
    expect(shore.fromHeight).toBe(1);
    expect(shore.toHeight).toBe(0);
    expect(shore.removedRoads).toEqual([{ x: 1, y: 1 }]);
    expect(shore.roadEffect).toBe('removed');
    expect(shore.cost).toBe(60);
    const shoreResult = terraformLower(shoreHost, 1, 1);
    expect(shoreResult).toEqual({ ok: true, cost: 60, removedRoads: [{ x: 1, y: 1 }] });
    expect(heightAt(shoreHost, 1, 1)).toBe(0);
    expect(hasRoad(shoreHost, 1, 1)).toBe(false);
    expect(hasRoad(shoreHost, 2, 1)).toBe(true);
    expect(shoreHost.roadVersion).toBe(1);
    expect(shoreHost.graphVersion).toBe(1);

    // Raising a non-road tile next to one road keeps that road when the new grade is 1.
    const edgeHost = makeHost(4, 1, { roads: [{ x: 2, y: 1 }] });
    const edge = previewRaise(edgeHost, 1, 1);
    expect(edge.ok).toBe(true);
    expect(edge.removedRoads).toEqual([]);
    expect(edge.roadEffect).toBe('kept');
    expect(terraformRaise(edgeHost, 1, 1).ok).toBe(true);
    expect(hasRoad(edgeHost, 2, 1)).toBe(true);
    expect(heightAt(edgeHost, 1, 1)).toBe(2);
    expect(edgeHost.roadVersion).toBe(1);
    expect(edgeHost.graphVersion).toBe(1);

    // Leveling a road tile down to 0 removes its own road just like lowering does.
    const levelHost = makeHost(4, 1, { roads: [{ x: 1, y: 1 }] });
    const levelPlan = previewLevel(levelHost, 1, 1, 0);
    expect(levelPlan.ok).toBe(true);
    expect(levelPlan.removedRoads).toEqual([{ x: 1, y: 1 }]);
    expect(levelPlan.roadEffect).toBe('removed');
    expect(terraformLevel(levelHost, 1, 1, 0)).toEqual({
      ok: true,
      cost: 90,
      removedRoads: [{ x: 1, y: 1 }],
    });
    expect(hasRoad(levelHost, 1, 1)).toBe(false);
    expect(heightAt(levelHost, 1, 1)).toBe(0);
  });

  test('structures and town tiles are protected and nearby grade checks reject steepening', () => {
    const occupiedHost = makeHost(5, 1, {
      depots: [{ tile: { x: 1, y: 1 } }],
      stations: [{ tile: { x: 2, y: 1 } }],
      industries: [{ tiles: [{ x: 3, y: 1 }, { x: 3, y: 2 }] }],
      towns: [{ tile: { x: 4, y: 1 }, buildings: [{ tile: { x: 4, y: 1 } }] }],
    });
    const occupied: TileCoord[] = [
      { x: 1, y: 1 }, // depot
      { x: 2, y: 1 }, // truck stop
      { x: 3, y: 1 }, // industry footprint
      { x: 3, y: 2 }, // second footprint tile
      { x: 4, y: 1 }, // town center and building
    ];
    for (const tile of occupied) {
      for (const plan of [
        previewRaise(occupiedHost, tile.x, tile.y),
        previewLower(occupiedHost, tile.x, tile.y),
        previewLevel(occupiedHost, tile.x, tile.y, 2),
      ]) {
        expect(plan.ok).toBe(false);
        expect(plan.error).toBe('Cannot terraform a tile with a structure on it.');
        expect(plan.removedRoads).toEqual([]);
        expect(terraformRaise(occupiedHost, tile.x, tile.y).ok).toBe(false);
        expect(terraformLower(occupiedHost, tile.x, tile.y).ok).toBe(false);
        expect(terraformLevel(occupiedHost, tile.x, tile.y, 2).ok).toBe(false);
      }
    }
    expect(occupiedHost.state.money).toBe(10_000);
    expect(occupiedHost.roadVersion).toBe(0);
    expect(occupiedHost.graphVersion).toBe(0);
    expect(heightAt(occupiedHost, 1, 1)).toBe(1);
    expect(heightAt(occupiedHost, 4, 1)).toBe(1);

    // A change next to a structure that leaves its ground non-flat is rejected.
    const neighbors: HostOptions[] = [
      { depots: [{ tile: { x: 2, y: 1 } }] },
      { stations: [{ tile: { x: 2, y: 1 } }] },
      { industries: [{ tiles: [{ x: 2, y: 1 }, { x: 2, y: 2 }] }] },
      { towns: [{ tile: { x: 2, y: 1 }, buildings: [{ tile: { x: 2, y: 1 } }] }] },
    ];
    for (const options of neighbors) {
      const host = makeHost(4, 1, options);
      for (const plan of [
        previewRaise(host, 1, 1),
        previewLower(host, 1, 1),
        previewLevel(host, 1, 1, 2),
        previewLevel(host, 1, 1, 0),
      ]) {
        expect(plan.ok).toBe(false);
        expect(plan.error).toBe('Terraforming would leave a structure on too-steep ground.');
        expect(plan.removedRoads).toEqual([]);
      }
      expect(terraformRaise(host, 1, 1)).toEqual({
        ok: false,
        error: 'Terraforming would leave a structure on too-steep ground.',
      });
      expect(terraformLevel(host, 1, 1, 2).ok).toBe(false);
      expect(terraformLower(host, 1, 1).ok).toBe(false);
      expect(heightAt(host, 1, 1)).toBe(1);
      expect(host.state.money).toBe(10_000);
      expect(host.roadVersion).toBe(0);
      expect(host.graphVersion).toBe(0);
    }

    // Flattening ground next to a structure is safe and allowed: the structure tile was on
    // a grade-1 slope and becomes flat again.
    const flattenHost = makeHost(4, 1, { depots: [{ tile: { x: 2, y: 1 } }] });
    setHeight(flattenHost, 1, 1, 2);
    const flatten = previewLower(flattenHost, 1, 1);
    expect(flatten.ok).toBe(true);
    expect(flatten.fromHeight).toBe(2);
    expect(flatten.toHeight).toBe(1);
    expect(flatten.cost).toBe(60);
    expect(flatten.roadEffect).toBe('none');
    expect(terraformLower(flattenHost, 1, 1)).toEqual({
      ok: true,
      cost: 60,
      removedRoads: [],
    });
    expect(heightAt(flattenHost, 1, 1)).toBe(1);
    expect(flattenHost.state.depots).toEqual([{ tile: { x: 2, y: 1 } }]);
    expect(flattenHost.roadVersion).toBe(1);
    expect(flattenHost.graphVersion).toBe(1);
    expect(flattenHost.state.money).toBe(9940);

    // Rejected structure actions do not move, delete or alter the structure lists.
    const stateRef = occupiedHost.state;
    expect(stateRef.depots).toHaveLength(1);
    expect(stateRef.stations).toHaveLength(1);
    expect(stateRef.industries[0]!.tiles).toEqual([
      { x: 3, y: 1 },
      { x: 3, y: 2 },
    ]);
    expect(stateRef.towns[0]!.buildings).toEqual([{ tile: { x: 4, y: 1 } }]);
  });

  test('works on a live Simulation host and keeps the saved state consistent', () => {
    const sim = Simulation.newGame(1);
    let chosen: TerraformPreview | null = null;
    for (let y = 0; y < sim.size && !chosen; y++) {
      for (let x = 0; x < sim.size; x++) {
        const plan = previewRaise(sim, x, y);
        if (plan.ok) {
          chosen = plan;
          break;
        }
      }
    }
    expect(chosen).not.toBeNull();
    if (!chosen) throw new Error('expected a terraformable tile');
    const startMoney = sim.state.money;
    const startRoads = sim.roadVersion;
    const startGraph = sim.graphVersion;
    const beforeIndex = sim.index(chosen.x, chosen.y);
    expect(sim.state.heights[beforeIndex]).toBe(chosen.fromHeight);
    expect(chosen.toHeight).toBe(chosen.fromHeight + 1);
    expect(chosen.cost).toBe(80);
    expect(chosen.removedRoads).toEqual([]);

    const result = terraformRaise(sim, chosen.x, chosen.y);
    expect(result.ok).toBe(true);
    expect(result.cost).toBe(chosen.cost);
    expect(sim.state.heights[beforeIndex]).toBe(chosen.toHeight);
    expect(sim.state.money).toBe(startMoney - chosen.cost);
    expect(sim.roadVersion).toBe(startRoads + 1);
    expect(sim.graphVersion).toBe(startGraph + 1);
    expect(sim.state.heights).toHaveLength(sim.size * sim.size);
    expect(() => sim.tick()).not.toThrow();
    expect(sim.state.heights[beforeIndex]).toBe(chosen.toHeight);

    // A generated town tile is protected on the real simulation host as well.
    const townTile = sim.state.towns[0]?.buildings[0]?.tile ?? sim.state.towns[0]?.tile;
    if (townTile) {
      const townIndex = townTile.y * sim.size + townTile.x;
      const townHeightBefore = sim.state.heights[townIndex];
      const townMoneyBefore = sim.state.money;
      const blocked = previewRaise(sim, townTile.x, townTile.y);
      expect(blocked.ok).toBe(false);
      expect(blocked.error).toBe('Cannot terraform a tile with a structure on it.');
      expect(terraformRaise(sim, townTile.x, townTile.y).ok).toBe(false);
      expect(sim.state.heights[townIndex]).toBe(townHeightBefore);
      expect(sim.state.money).toBe(townMoneyBefore);
      expect(sim.graphVersion).toBe(startGraph + 1);
      expect(sim.roadVersion).toBe(startRoads + 1);
    }
  });
});
