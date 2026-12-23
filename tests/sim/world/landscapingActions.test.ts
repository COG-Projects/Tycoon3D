import { describe, expect, test } from 'bun:test';
import { Simulation } from '../../../src/sim/simulation';
import type { TileCoord } from '../../../src/sim/types';
import {
  TERRAFORM_RULES,
  previewLevel,
  previewLower,
  previewRaise,
  terraformLevel,
  terraformLower,
  terraformRaise,
} from '../../../src/sim/world/actions';
import {
  applyTerraformPreview,
  type TerraformHost,
  type TerraformPreview,
  type TerraformState,
} from '../../../src/sim/world/terraform';

// UI-065 landscaping actions: Raise, Lower and Level preview cost and a blocked
// reason before apply; a valid preview charges money once and changes heights.

function makeHost(money = 10_000, size = 3): TerraformHost {
  const state: TerraformState = {
    mapSize: size,
    heights: new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money,
    industries: [],
    towns: [],
    depots: [],
    stations: [],
  };
  return { state, roadVersion: 0, graphVersion: 0 };
}

function indexOf(host: TerraformHost, x: number, y: number): number {
  return y * host.state.mapSize + x;
}

function heightAt(host: TerraformHost, x: number, y: number): number {
  return host.state.heights[indexOf(host, x, y)]!;
}

function setHeight(host: TerraformHost, x: number, y: number, height: number): void {
  host.state.heights[indexOf(host, x, y)] = height;
}

describe('UI-065 landscaping terraform actions', () => {
  test('Raise, Lower and Level preview cost and blocked reasons without changing state', () => {
    const host = makeHost(1000);

    const raise = previewRaise(host, 1, 1);
    expect(raise.ok).toBe(true);
    expect(raise.error).toBeUndefined();
    expect(raise.fromHeight).toBe(1);
    expect(raise.toHeight).toBe(2);
    expect(raise.cost).toBe(80);

    const lower = previewLower(host, 1, 1);
    expect(lower.ok).toBe(true);
    expect(lower.fromHeight).toBe(1);
    expect(lower.toHeight).toBe(0);
    expect(lower.cost).toBe(60);

    const level = previewLevel(host, 1, 1, 3);
    expect(level.ok).toBe(true);
    expect(level.fromHeight).toBe(1);
    expect(level.toHeight).toBe(3);
    expect(level.cost).toBe(TERRAFORM_RULES.levelBaseCost + 2 * TERRAFORM_RULES.levelCostPerStep);
    expect(level.cost).toBe(140);

    // Previews alone leave heights, money and versions untouched.
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(1000);
    expect(host.roadVersion).toBe(0);
    expect(host.graphVersion).toBe(0);

    // Not enough money: the preview still shows the price and the blocked reason.
    const poor = makeHost(50);
    for (const [plan, cost] of [
      [previewRaise(poor, 1, 1), 80],
      [previewLower(poor, 1, 1), 60],
      [previewLevel(poor, 1, 1, 3), 140],
    ] as const) {
      expect(plan.ok).toBe(false);
      expect(plan.error).toBe('Not enough money for terraforming.');
      expect(plan.cost).toBe(cost);
    }

    // Height limits, no-op levels and bad targets report a reason.
    setHeight(host, 0, 0, TERRAFORM_RULES.maxHeight);
    const atMax = previewRaise(host, 0, 0);
    expect(atMax.ok).toBe(false);
    expect(atMax.error).toBe('Tile is already at the maximum height.');
    expect(atMax.cost).toBe(0);

    setHeight(host, 2, 0, 0);
    const atMin = previewLower(host, 2, 0);
    expect(atMin.ok).toBe(false);
    expect(atMin.error).toBe('Tile is already at the lowest height.');
    expect(atMin.cost).toBe(0);

    const same = previewLevel(host, 1, 1, 1);
    expect(same.ok).toBe(false);
    expect(same.error).toBe('Tile is already at this height.');

    const badTarget = previewLevel(host, 1, 1, TERRAFORM_RULES.maxHeight + 1);
    expect(badTarget.ok).toBe(false);
    expect(badTarget.error).toBe('Target height must be a whole number from 0 to 6.');
    expect(badTarget.cost).toBe(0);

    // Structure tiles cannot be terraformed.
    const occupied = makeHost(1000);
    occupied.state.depots = [{ tile: { x: 2, y: 2 } }];
    const blocked = previewRaise(occupied, 2, 2);
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toBe('Cannot terraform a tile with a structure on it.');

    // Blocked previews applied directly fail with the same reason.
    expect(applyTerraformPreview(poor, previewRaise(poor, 1, 1))).toEqual({
      ok: false,
      error: 'Not enough money for terraforming.',
    });
    expect(terraformRaise(occupied, 2, 2)).toEqual({
      ok: false,
      error: 'Cannot terraform a tile with a structure on it.',
    });
    expect(terraformLevel(poor, 1, 1, 3).ok).toBe(false);
    expect(terraformLower(occupied, 2, 2).ok).toBe(false);

    expect(poor.state.money).toBe(50);
    expect(heightAt(poor, 1, 1)).toBe(1);
    expect(poor.roadVersion).toBe(0);
    expect(poor.graphVersion).toBe(0);
    expect(heightAt(occupied, 2, 2)).toBe(1);
    expect(occupied.state.money).toBe(1000);
    expect(occupied.roadVersion).toBe(0);
    expect(occupied.graphVersion).toBe(0);
  });

  test('applying a valid preview deducts money once and updates terrain heights', () => {
    const host = makeHost(1000);

    const raise = previewRaise(host, 1, 1);
    const raised = applyTerraformPreview(host, raise);
    expect(raised).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(host, 1, 1)).toBe(2);
    expect(host.state.money).toBe(920);
    expect(host.roadVersion).toBe(1);
    expect(host.graphVersion).toBe(1);

    // Re-applying the same preview is stale: no second charge or height change.
    expect(applyTerraformPreview(host, raise)).toEqual({
      ok: false,
      error: 'Terraform plan is stale.',
    });
    expect(heightAt(host, 1, 1)).toBe(2);
    expect(host.state.money).toBe(920);

    // Previews are live: Lower now sees height 2 and Level goes to height 4.
    const lower = previewLower(host, 1, 1);
    expect(lower.fromHeight).toBe(2);
    expect(lower.toHeight).toBe(1);
    expect(lower.cost).toBe(60);
    expect(applyTerraformPreview(host, lower).ok).toBe(true);
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(860);

    const levelUp = previewLevel(host, 1, 1, 4);
    expect(levelUp.cost).toBe(40 + 3 * 50);
    expect(applyTerraformPreview(host, levelUp)).toEqual({
      ok: true,
      cost: 190,
      removedRoads: [],
    });
    expect(heightAt(host, 1, 1)).toBe(4);
    expect(host.state.money).toBe(670);

    const levelDown = previewLevel(host, 1, 1, 1);
    expect(levelDown.cost).toBe(190);
    expect(applyTerraformPreview(host, levelDown).ok).toBe(true);
    expect(heightAt(host, 1, 1)).toBe(1);
    expect(host.state.money).toBe(480);

    // The action helpers preview and apply in one call and charge once each.
    expect(terraformRaise(host, 0, 0)).toEqual({ ok: true, cost: 80, removedRoads: [] });
    expect(heightAt(host, 0, 0)).toBe(2);
    expect(host.state.money).toBe(400);
    expect(terraformLower(host, 0, 0)).toEqual({ ok: true, cost: 60, removedRoads: [] });
    expect(heightAt(host, 0, 0)).toBe(1);
    expect(host.state.money).toBe(340);
    expect(terraformLevel(host, 0, 0, 2)).toEqual({ ok: true, cost: 90, removedRoads: [] });
    expect(heightAt(host, 0, 0)).toBe(2);
    expect(host.state.money).toBe(250);
    expect(host.roadVersion).toBe(7);
    expect(host.graphVersion).toBe(7);
  });

  test('preview and apply work on a live Simulation host', () => {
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

    const tileIndex = sim.index(chosen.x, chosen.y);
    const startMoney = sim.state.money;
    const startRoads = sim.roadVersion;
    const startGraph = sim.graphVersion;
    expect(sim.state.heights[tileIndex]).toBe(chosen.fromHeight);
    expect(chosen.toHeight).toBe(chosen.fromHeight + 1);
    expect(chosen.cost).toBe(80);

    const result = applyTerraformPreview(sim, chosen);
    expect(result.ok).toBe(true);
    expect(result.cost).toBe(80);
    expect(sim.state.heights[tileIndex]).toBe(chosen.toHeight);
    expect(sim.state.money).toBe(startMoney - 80);
    expect(sim.roadVersion).toBe(startRoads + 1);
    expect(sim.graphVersion).toBe(startGraph + 1);
    expect(() => sim.tick()).not.toThrow();
    expect(sim.state.heights[tileIndex]).toBe(chosen.toHeight);

    // A stale preview replay on the live host cannot charge again.
    expect(applyTerraformPreview(sim, chosen).ok).toBe(false);
    expect(sim.state.money).toBe(startMoney - 80);
    expect(sim.state.heights[tileIndex]).toBe(chosen.toHeight);
  });
});
