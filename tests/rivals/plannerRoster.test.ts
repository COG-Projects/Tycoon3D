import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_VEHICLE_REGISTRY } from '../../src/sim/fleet/liveMovement';
import { planRivalNetwork } from '../../src/sim/rivals/planner';
import type { GameState, IndustryState, TileCoord, TownState } from '../../src/sim/types';
import { createUnlockState } from '../../src/sim/unlocks/registry';

// RIV-014: the rival planner uses the real boat and plane rosters from the shared live
// vehicle registry instead of the old reference copies.

interface WorldOptions {
  size?: number;
  heights?: number[];
  industries?: Array<{ typeId: string; x: number; y: number }>;
  towns?: Array<{
    name?: string;
    kind?: 'village' | 'town' | 'city';
    x: number;
    y: number;
    buildings?: TileCoord[];
  }>;
  money?: number;
}

function rectTiles(x: number, y: number, width = 2, height = 2): TileCoord[] {
  const tiles: TileCoord[] = [];
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) tiles.push({ x: x + dx, y: y + dy });
  }
  return tiles;
}

function makeWorld(options: WorldOptions = {}): GameState {
  const size = options.size ?? 30;
  const industries: IndustryState[] = (options.industries ?? []).map((spec, index) => ({
    id: index + 1,
    typeId: spec.typeId,
    tile: { x: spec.x, y: spec.y },
    rotation: 0,
    tiles: rectTiles(spec.x, spec.y).map((tile) => ({ ...tile })),
    stock: 0,
    inputStock: 0,
  }));
  const towns: TownState[] = (options.towns ?? []).map((spec, index) => {
    const buildings = spec.buildings ?? [
      { x: spec.x, y: spec.y },
      { x: spec.x + 1, y: spec.y },
      { x: spec.x, y: spec.y + 1 },
    ];
    return {
      id: index + 1,
      name: spec.name ?? `Town ${index + 1}`,
      kind: spec.kind ?? 'town',
      tile: { x: spec.x, y: spec.y },
      buildings: buildings.map((tile) => ({
        tile: { ...tile },
        variant: 0,
        floors: 1,
        rotation: 0,
      })),
    };
  });
  const money = options.money ?? 100_000;
  return {
    version: 9,
    seed: 1,
    mapSize: size,
    heights: options.heights ?? new Array<number>(size * size).fill(1),
    roads: new Array<boolean>(size * size).fill(false),
    money,
    buildSpend: 0,
    day: 0,
    tickInDay: 0,
    nextId: 100,
    industries,
    towns,
    depots: [],
    stations: [],
    truck: null,
    company: {
      id: 1,
      name: 'Tycoon Transport',
      cash: money,
      debt: 0,
      stats: {},
    },
    vehicles: [],
    routes: [],
    groups: [],
    unlocks: createUnlockState(),
    ledger: [],
    recipes: {},
    consumerDemand: {},
  } as GameState;
}

describe('RIV-014 rival planner vehicle rosters', () => {
  test('planner reads the live registry and has no reference plane or boat copies', () => {
    const rivalsDir = join(import.meta.dir, '../../src/sim/rivals');
    const plannerDir = join(rivalsDir, 'planner');
    const modules = readdirSync(plannerDir)
      .filter((name) => name.endsWith('.ts'))
      .sort()
      .map((name) => readFileSync(join(plannerDir, name), 'utf8'));
    const source = [
      readFileSync(join(rivalsDir, 'planner.ts'), 'utf8'),
      ...modules,
    ].join('\n');
    expect(source).not.toContain('DEFAULT_PLANE_TYPES');
    expect(source).not.toContain('DEFAULT_BOAT_TYPES');
    expect(source).not.toContain('sky_hopper');
    expect(source).not.toContain('river_barge');
    expect(source).toMatch(/import\s*\{[^}]*LIVE_VEHICLE_REGISTRY[^}]*\}\s*from\s*'(?:\.\.\/)+fleet\/liveMovement'/);
    expect(source).toContain('LIVE_VEHICLE_REGISTRY.types');
  });

  test('plans a real plane type from the registry on a long air lane', () => {
    const size = 280;
    const state = makeWorld({
      size,
      industries: [{ typeId: 'bakery', x: 4, y: 5 }],
      towns: [
        {
          name: 'Airtown',
          kind: 'town',
          x: 271,
          y: 5,
          buildings: [
            { x: 271, y: 5 },
            { x: 272, y: 5 },
            { x: 271, y: 6 },
          ],
        },
      ],
      money: 1_000_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['plane'], maxPlans: 1 });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expect(plan.transport).toBe('plane');
    expect(plan.cargoId).toBe('bread');
    // The lane is longer than the 240-tile range of every old reference plane, so only a
    // real registry plane (up to e_jumbo at 340 tiles) can serve it.
    expect(plan.distanceTiles).toBeGreaterThan(240);
    const type = LIVE_VEHICLE_REGISTRY.byId.get(plan.vehicle.typeId);
    expect(type).toBeDefined();
    expect(type!.transport).toBe('plane');
    if (type!.transport !== 'plane') throw new Error('expected a plane');
    expect(plan.vehicle.unitTypeIds).toEqual([type!.id]);
    expect(plan.vehicle.purchaseCost).toBe(type!.purchaseCost);
    expect(plan.vehicle.runningCostPerDay).toBe(type!.runningCostPerDay);
    expect(plan.vehicle.capacity).toBe(type!.capacity);
    expect(plan.vehicle.speedTilesPerSec).toBe(type!.speedTilesPerSec);
    expect(plan.vehicle.range).toBe(type!.range);
    expect(plan.distanceTiles).toBeLessThanOrEqual(type!.range);
    expect(plan.vehicle.range).not.toBeNull();
    expect(plan.vehicle.range as number).toBeGreaterThan(240);
    const oldDefaults = ['sky_hopper', 'cargo_twin', 'freight_jet', 'sky_cruiser'];
    expect(oldDefaults).not.toContain(plan.vehicle.typeId);
  });

  test('plans a real boat type from the registry on a water lane', () => {
    const size = 26;
    const heights = new Array<number>(size * size).fill(1);
    for (let y = 0; y < size; y++) {
      for (let x = 9; x <= 15; x++) heights[y * size + x] = 0;
    }
    const state = makeWorld({
      size,
      heights,
      industries: [
        { typeId: 'quarry', x: 4, y: 5 },
        { typeId: 'steel_mill', x: 18, y: 5 },
      ],
      money: 200_000,
    });

    const result = planRivalNetwork(state, null, { modes: ['boat'], maxPlans: 1 });

    expect(result.plans).toHaveLength(1);
    const plan = result.plans[0];
    expect(plan.transport).toBe('boat');
    expect(plan.cargoId).toBe('stone');
    const type = LIVE_VEHICLE_REGISTRY.byId.get(plan.vehicle.typeId);
    expect(type).toBeDefined();
    expect(type!.transport).toBe('boat');
    if (type!.transport !== 'boat') throw new Error('expected a boat');
    expect(plan.vehicle.unitTypeIds).toEqual([type!.id]);
    expect(plan.vehicle.purchaseCost).toBe(type!.purchaseCost);
    expect(plan.vehicle.runningCostPerDay).toBe(type!.runningCostPerDay);
    expect(plan.vehicle.capacity).toBe(type!.capacity);
    expect(plan.vehicle.speedTilesPerSec).toBe(type!.speedTilesPerSec);
    expect(plan.vehicle.draft).toBe(type!.draft);
    expect(type!.cargoClasses).toContain('bulk');
    // The old reference boat list held only four types; the real registry has more, and the
    // picked boat must be a real registry ship type.
    const registryBoats = LIVE_VEHICLE_REGISTRY.types.filter((entry) => entry.transport === 'boat');
    expect(registryBoats.length).toBeGreaterThan(4);
    // A newer real ship (not in the old four-type reference list) wins this lane.
    const oldDefaults = ['river_barge', 'coastal_coaster', 'harbour_tanker', 'container_coaster'];
    expect(oldDefaults).not.toContain(plan.vehicle.typeId);
  });
});
