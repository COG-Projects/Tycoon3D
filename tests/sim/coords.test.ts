import { describe, expect, test } from 'bun:test';
import { validateGameState } from '../../src/save';
import { Simulation } from '../../src/sim/simulation';

// QA-035 facade coordinate validation.
// Every tile coordinate that reaches Simulation must be a whole number inside the map.
// Non-integer, NaN, Infinity, string and out-of-range coordinates must return ok false
// with no throw, no charge and no state change, so fractional depots or stations can
// never enter the state or a save.

const BAD_VALUES: ReadonlyArray<{ label: string; value: unknown }> = [
  { label: 'NaN', value: Number.NaN },
  { label: '5.5', value: 5.5 },
  { label: 'string 5', value: '5' },
  { label: '-1', value: -1 },
  { label: 'Infinity', value: Number.POSITIVE_INFINITY },
  { label: '-Infinity', value: Number.NEGATIVE_INFINITY },
];

function snapshot(sim: Simulation): string {
  return JSON.stringify({
    money: sim.state.money,
    buildSpend: sim.state.buildSpend,
    roads: sim.state.roads.filter(Boolean).length,
    depots: sim.state.depots.length,
    stations: sim.state.stations.length,
    truck: sim.state.truck,
    orders: sim.state.truck?.orders.length ?? 0,
  });
}

function setupWithTruck(sim: Simulation): { x: number; y: number } {
  sim.state.money = 500_000;
  for (let y = 1; y < sim.size - 1; y++) {
    for (let x = 1; x < sim.size - 1; x++) {
      const i = sim.index(x, y);
      if (sim.state.heights[i] <= 0 || sim.state.roads[i]) continue;
      if (sim.industryAt(x, y) || sim.townBuildingAt(x, y)) continue;
      if (sim.buildRoad(x, y).ok && sim.buyTruck(x, y).ok) return { x, y };
    }
  }
  throw new Error('Could not place a road and truck.');
}

describe('QA-035 facade coordinate validation', () => {
  test('inBounds accepts whole in-range tiles and rejects bad coordinates', () => {
    const sim = Simulation.newGame(1);
    expect(sim.inBounds(0, 0)).toBe(true);
    expect(sim.inBounds(sim.size - 1, sim.size - 1)).toBe(true);
    for (const bad of [...BAD_VALUES, { label: 'size', value: sim.size }]) {
      expect(sim.inBounds(bad.value as number, 1), `x ${bad.label}`).toBe(false);
      expect(sim.inBounds(1, bad.value as number), `y ${bad.label}`).toBe(false);
      expect(sim.inBounds(bad.value as number, bad.value as number), `xy ${bad.label}`).toBe(false);
    }
    expect(sim.isWater(Number.NaN, 1)).toBe(false);
    expect(sim.hasRoad(5.5, 1)).toBe(false);
  });

  test('build, buy, order, bulldoze and line checks reject bad coordinates with no change', () => {
    const sim = Simulation.newGame(1);
    const tile = setupWithTruck(sim);
    const before = snapshot(sim);
    const badCases: Array<{ label: string; x: unknown; y: unknown }> = [];
    for (const bad of BAD_VALUES) {
      badCases.push({ label: `x ${bad.label}`, x: bad.value, y: tile.y });
      badCases.push({ label: `y ${bad.label}`, x: tile.x, y: bad.value });
    }
    badCases.push({ label: 'x size', x: sim.size, y: tile.y });
    badCases.push({ label: 'y size', x: tile.x, y: sim.size });

    for (const c of badCases) {
      const x = c.x as number;
      const y = c.y as number;
      for (const [name, call] of [
        ['buildRoad', () => sim.buildRoad(x, y)],
        ['removeRoad', () => sim.removeRoad(x, y)],
        ['bulldoze', () => sim.bulldoze(x, y)],
        ['buildDepot', () => sim.buildDepot(x, y)],
        ['buildStation', () => sim.buildStation(x, y)],
        ['checkBuyTruck', () => sim.checkBuyTruck(x, y)],
        ['buyTruck', () => sim.buyTruck(x, y)],
        ['addOrderAt', () => sim.addOrderAt(x, y)],
      ] as const) {
        let result: { ok: boolean; error?: string } | null = null;
        expect(() => {
          result = call();
        }, `${name} throws for ${c.label}`).not.toThrow();
        expect(result?.ok, `${name} for ${c.label}`).toBe(false);
        expect(result?.error, `${name} error for ${c.label}`).toBeTruthy();
      }

      for (const [name, from, to] of [
        ['checkRoadLine build invalid from', { x, y }, { x: tile.x, y: tile.y }],
        ['checkRoadLine build invalid to', { x: tile.x, y: tile.y }, { x, y }],
        ['checkRoadLine remove invalid', { x, y }, { x, y }],
      ] as const) {
        let plan: { ok: boolean; tiles: unknown[]; cost: number } | null = null;
        expect(() => {
          plan = sim.checkRoadLine(from, to, name.includes('remove') ? 'remove' : 'build');
        }, `${name} throws for ${c.label}`).not.toThrow();
        expect(plan?.ok, `${name} for ${c.label}`).toBe(false);
        expect(plan?.tiles, `${name} tiles for ${c.label}`).toEqual([]);
        expect(plan?.cost, `${name} cost for ${c.label}`).toBe(0);
      }

      expect(snapshot(sim), `state after ${c.label}`).toBe(before);
    }

    // Valid coordinates still work on the same facade.
    let free: { x: number; y: number } | null = null;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ] as const) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (sim.checkRoad(x, y).ok) {
        free = { x, y };
        break;
      }
    }
    expect(free).not.toBeNull();
    if (!free) throw new Error('No free tile next to the truck.');
    expect(sim.checkRoadLine(free, free, 'build').ok).toBe(true);
    expect(sim.checkRoadLine(free, free, 'remove').ok).toBe(false);
    expect(sim.buildRoad(free.x, free.y).ok).toBe(true);
    expect(sim.removeRoad(free.x, free.y).ok).toBe(true);
  });

  test('fractional depot or station coordinates cannot corrupt the state or a save', () => {
    const sim = Simulation.newGame(2);
    sim.state.money = 500_000;
    const before = snapshot(sim);

    for (const [x, y] of [
      [5.5, 5.5],
      [5.5, 6],
      [6, 5.5],
      [Number.NaN, 5],
      [5, Number.POSITIVE_INFINITY],
      ['7' as unknown as number, 7],
      [-0.5, 8],
    ] as const) {
      expect(sim.buildDepot(x, y).ok, `depot (${String(x)},${String(y)})`).toBe(false);
      expect(sim.buildStation(x, y).ok, `station (${String(x)},${String(y)})`).toBe(false);
    }
    expect(snapshot(sim)).toBe(before);
    expect(sim.state.depots).toEqual([]);
    expect(sim.state.stations).toEqual([]);

    // The clean state still validates as a save and round-trips through JSON.
    const raw = JSON.parse(JSON.stringify(sim.state)) as unknown;
    expect(validateGameState(raw)).not.toBeNull();
    expect(sim.state.depots.every((d) => Number.isInteger(d.tile.x) && Number.isInteger(d.tile.y))).toBe(
      true,
    );
  });
});
