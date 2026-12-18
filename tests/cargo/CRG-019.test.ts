import { describe, expect, test } from 'bun:test';
import { CARGO_CATALOG, getCargo } from '../../src/data/cargo/catalog';
import { CARGO_TYPES, getCargoType } from '../../src/data/cargoTypes';
import { ECONOMY } from '../../src/data/costs';
import {
  INDUSTRY_MODEL_BUILDERS,
  INDUSTRY_TYPES,
  getIndustryType,
  rotateOffset,
  type IndustryType,
} from '../../src/data/industries';
import {
  INDUSTRY_CATALOG,
  getIndustry,
  recipesForIndustry,
} from '../../src/data/industries/catalog';
import { getOrientation, type Orientation } from '../../src/data/orientation';
import { SETTINGS } from '../../src/data/settings';
import { validateGameState } from '../../src/save';
import { generateIndustries } from '../../src/sim/industryGen';
import {
  checkPlacementHint,
  footprintPadHeight,
  footprintTouchesWater,
  meetsPlacementHint,
  placementHintFor,
} from '../../src/sim/industryPlacement';
import { SAVE_VERSION, Simulation } from '../../src/sim/simulation';
import { generateHeights } from '../../src/sim/terrain';
import type { IndustryState, StationState, TileCoord, TruckState } from '../../src/sim/types';

const SEEDS = [
  1, 2, 3, 7, 42, 1337, 2024, 9917, 12345, 31337, 424242, 1000, 1019, 5555, 7777, 8888, 9001,
  2025, 2026, 99999,
] as const;

const BEHAVIOUR_SEED = 2024;

const FIRST_EIGHT_INDUSTRY_IDS = [
  'farm',
  'mill',
  'bakery',
  'market',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
  'furniture_store',
];

const NEW_INDUSTRY_IDS = [
  'dairy',
  'cold_store',
  'quarry',
  'mine',
  'coal_mine',
  'steel_mill',
  'machine_works',
  'factory',
  'oil_well',
  'refinery',
  'fuel_depot',
  'power_plant',
  'chemical_plant',
  'pharmacy',
  'post_office',
  'sorting_hub',
];

const FIRST_SIX_CARGO_IDS = ['grain', 'flour', 'bread', 'logs', 'planks', 'furniture'];

const NEW_CARGO_IDS = [
  'milk',
  'stone',
  'iron_ore',
  'coal',
  'steel',
  'machinery',
  'goods',
  'crude_oil',
  'fuel',
  'chemicals',
  'medicine',
  'mail',
  'parcels',
];

const LIVE_MODELS = [
  'farm',
  'mill',
  'bakery',
  'market',
  'logging_camp',
  'sawmill',
  'furniture_workshop',
  'furniture_store',
];

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
];

function tileKey(x: number, y: number): string {
  return `${x},${y}`;
}

function isFreeLand(sim: Simulation, x: number, y: number): boolean {
  if (!sim.inBounds(x, y)) return false;
  const i = sim.index(x, y);
  if (sim.state.heights[i] <= 0) return false;
  if (sim.state.roads[i]) return false;
  if (sim.industryAt(x, y) || sim.depotAt(x, y) || sim.stationAt(x, y)) return false;
  if (sim.townBuildingAt(x, y)) return false;
  return true;
}

interface StopSetup {
  stationTile: TileCoord;
  entryTile: TileCoord;
  orientation: Orientation;
  station: StationState;
  truck: TruckState;
}

// Build a real truck stop next to one industry, a road on its entry tile and a truck on that road.
function setupStop(sim: Simulation, industry: IndustryState): StopSetup {
  const candidates: TileCoord[] = [];
  for (const tile of industry.tiles) {
    for (const [dx, dy] of NEIGHBOURS) {
      const x = tile.x + dx;
      const y = tile.y + dy;
      if (!isFreeLand(sim, x, y)) continue;
      if (candidates.some((c) => c.x === x && c.y === y)) continue;
      if (sim.adjacentIndustry(x, y)?.id !== industry.id) continue;
      candidates.push({ x, y });
    }
  }
  candidates.sort((a, b) => a.y - b.y || a.x - b.x);

  for (const stationTile of candidates) {
    for (const orientation of [0, 1, 2, 3] as const) {
      const direction = getOrientation(orientation);
      const ex = stationTile.x + direction.dx;
      const ey = stationTile.y + direction.dy;
      if (!isFreeLand(sim, ex, ey)) continue;
      const entryTile = { x: ex, y: ey };

      const stationResult = sim.buildStation(stationTile.x, stationTile.y, orientation);
      if (!stationResult.ok) throw new Error(`buildStation failed: ${stationResult.error}`);
      const roadResult = sim.buildRoad(entryTile.x, entryTile.y);
      if (!roadResult.ok) throw new Error(`buildRoad failed: ${roadResult.error}`);
      const truckResult = sim.buyTruck(entryTile.x, entryTile.y);
      if (!truckResult.ok) throw new Error(`buyTruck failed: ${truckResult.error}`);

      const station = sim.stationAt(stationTile.x, stationTile.y);
      const truck = sim.state.truck;
      if (!station || !truck) throw new Error('Stop setup did not create a station and truck');
      return { stationTile, entryTile, orientation, station, truck };
    }
  }
  throw new Error(`No free stop spot next to ${industry.typeId}`);
}

// Payment for a stop on the truck's own tile: distance floors to 1 tile and zero trip ticks
// gives the top time factor (see Simulation.payDelivery and ECONOMY in src/data/costs.ts).
function deliveryPayment(cargoId: string, amount: number): number {
  const cargo = getCargoType(cargoId);
  return Math.round(ECONOMY.deliveryFee + cargo.payRatePerUnitPerTile * amount * ECONOMY.timeFactorMax);
}

function rotatedFootprint(type: IndustryType, anchor: TileCoord, rotation: number): string[] {
  return type.footprint
    .map(([dx, dy]) => {
      const [rx, ry] = rotateOffset(dx, dy, rotation);
      return tileKey(anchor.x + rx, anchor.y + ry);
    })
    .sort();
}

describe('CRG-019 live roster', () => {
  test('exposes all 24 catalog industries and 19 catalog cargos in catalog order', () => {
    expect(INDUSTRY_CATALOG.length).toBe(24);
    expect(INDUSTRY_TYPES.length).toBe(24);
    expect(CARGO_CATALOG.length).toBe(19);
    expect(CARGO_TYPES.length).toBe(19);

    expect(INDUSTRY_TYPES.map((type) => type.id)).toEqual(INDUSTRY_CATALOG.map((def) => def.id));
    expect(CARGO_TYPES.map((cargo) => cargo.id)).toEqual(CARGO_CATALOG.map((cargo) => cargo.id));
    expect(INDUSTRY_TYPES.slice(0, 8).map((type) => type.id)).toEqual(FIRST_EIGHT_INDUSTRY_IDS);
    expect(INDUSTRY_TYPES.slice(8).map((type) => type.id)).toEqual(NEW_INDUSTRY_IDS);
    expect(CARGO_TYPES.slice(0, 6).map((cargo) => cargo.id)).toEqual(FIRST_SIX_CARGO_IDS);
    expect(CARGO_TYPES.slice(6).map((cargo) => cargo.id)).toEqual(NEW_CARGO_IDS);
    expect(new Set(INDUSTRY_TYPES.map((type) => type.id)).size).toBe(24);
    expect(new Set(CARGO_TYPES.map((cargo) => cargo.id)).size).toBe(19);

    expect(getIndustryType('sorting_hub').name).toBe('Sorting Hub');
    expect(getCargoType('parcels').name).toBe('Parcels');
    expect(() => getIndustryType('not_an_industry')).toThrow();
    expect(() => getCargoType('not_a_cargo')).toThrow();
  });

  test('live industries derive legacy-compatible fields and model builders from the catalog', () => {
    // New catalog models map onto the eight existing live model builders.
    expect(new Set(Object.values(INDUSTRY_MODEL_BUILDERS)).size).toBe(LIVE_MODELS.length);
    for (const builder of Object.values(INDUSTRY_MODEL_BUILDERS)) {
      expect(LIVE_MODELS).toContain(builder);
    }

    for (const type of INDUSTRY_TYPES) {
      const def = getIndustry(type.id);
      expect(def.name).toBe(type.name);
      expect(def.kind).toBe(type.kind);
      expect(def.description).toBe(type.description);
      expect(def.footprint).toEqual(type.footprint);
      expect(def.wallColor).toBe(type.wallColor);
      expect(def.roofColor).toBe(type.roofColor);
      expect(def.accentColor).toBe(type.accentColor);
      expect(def.storage.outputCap).toBe(type.maxStock);
      expect(def.storage.inputCap).toBe(type.inputCap);
      expect(LIVE_MODELS).toContain(type.model);
      expect(INDUSTRY_MODEL_BUILDERS[def.model]).toBe(type.model);
      if (FIRST_EIGHT_INDUSTRY_IDS.includes(type.id)) {
        expect(String(type.model)).toBe(String(def.model));
      }

      const recipes = recipesForIndustry(type.id);
      const inputs = recipes.flatMap((recipe) => recipe.inputs.map((io) => io.cargoId));
      const outputs = recipes.flatMap((recipe) =>
        [...recipe.outputs, ...recipe.byproducts].map((io) => io.cargoId),
      );

      if (type.kind === 'producer') {
        expect(type.inputCargoId).toBeNull();
        expect(type.outputCargoId).not.toBeNull();
      } else if (type.kind === 'processor') {
        expect(type.inputCargoId).not.toBeNull();
        expect(type.outputCargoId).not.toBeNull();
      } else {
        expect(type.inputCargoId).not.toBeNull();
        expect(type.outputCargoId).toBeNull();
        expect(type.productionPerDay).toBe(0);
        expect(type.maxStock).toBe(0);
        expect(type.inputCap).toBe(0);
      }

      if (type.inputCargoId !== null) expect(inputs).toContain(type.inputCargoId);
      if (type.outputCargoId !== null) {
        expect(outputs).toContain(type.outputCargoId);
        let primaryRate = 0;
        for (const recipe of recipes) {
          for (const io of [...recipe.outputs, ...recipe.byproducts]) {
            if (io.cargoId === type.outputCargoId) primaryRate += io.amount * recipe.batchesPerDay;
          }
        }
        expect(type.productionPerDay).toBeCloseTo(primaryRate, 10);
        expect(type.productionPerDay).toBeGreaterThan(0);
      }
      for (const cargoId of [type.inputCargoId, type.outputCargoId]) {
        if (cargoId !== null) expect(getCargoType(cargoId).id).toBe(cargoId);
      }
    }

    // The original eight live industries keep their legacy single input/output fields and rates.
    const firstEight = INDUSTRY_TYPES.slice(0, 8).map((type) => ({
      id: type.id,
      input: type.inputCargoId,
      output: type.outputCargoId,
      rate: type.productionPerDay,
      maxStock: type.maxStock,
      inputCap: type.inputCap,
    }));
    expect(firstEight).toEqual([
      { id: 'farm', input: null, output: 'grain', rate: 1.5, maxStock: 10, inputCap: 0 },
      { id: 'mill', input: 'grain', output: 'flour', rate: 1.4, maxStock: 10, inputCap: 10 },
      { id: 'bakery', input: 'flour', output: 'bread', rate: 1.3, maxStock: 10, inputCap: 10 },
      { id: 'market', input: 'bread', output: null, rate: 0, maxStock: 0, inputCap: 0 },
      { id: 'logging_camp', input: null, output: 'logs', rate: 1.5, maxStock: 10, inputCap: 0 },
      { id: 'sawmill', input: 'logs', output: 'planks', rate: 1.4, maxStock: 10, inputCap: 10 },
      {
        id: 'furniture_workshop',
        input: 'planks',
        output: 'furniture',
        rate: 1.3,
        maxStock: 10,
        inputCap: 10,
      },
      { id: 'furniture_store', input: 'furniture', output: null, rate: 0, maxStock: 0, inputCap: 0 },
    ]);

    // New industries use their catalog recipes for one legacy primary input and output.
    const byId = new Map(INDUSTRY_TYPES.map((type) => [type.id, type]));
    expect(byId.get('sorting_hub')).toMatchObject({ inputCargoId: 'parcels', outputCargoId: null });
    expect(byId.get('post_office')).toMatchObject({ outputCargoId: 'mail', productionPerDay: 1.5 });
    expect(byId.get('refinery')).toMatchObject({
      inputCargoId: 'crude_oil',
      outputCargoId: 'fuel',
      productionPerDay: 0.75,
    });
    expect(byId.get('chemical_plant')).toMatchObject({
      inputCargoId: 'chemicals',
      outputCargoId: 'medicine',
    });
    expect(byId.get('steel_mill')).toMatchObject({
      inputCargoId: 'iron_ore',
      outputCargoId: 'steel',
    });
    expect(byId.get('factory')).toMatchObject({ inputCargoId: 'planks', outputCargoId: 'goods' });
    expect(byId.get('machine_works')).toMatchObject({
      inputCargoId: 'steel',
      outputCargoId: 'machinery',
    });
    expect(byId.get('power_plant')).toMatchObject({ inputCargoId: 'coal', outputCargoId: null });
    expect(byId.get('market')).toMatchObject({ inputCargoId: 'bread', outputCargoId: null });

    // Live cargos match the catalog values, and every cargo has a role in the live single-view
    // fields: the 17 producing industries cover 17 outputs and the 16 buying industries cover
    // the other inputs, so the union covers all 19 cargos.
    const producedBy = new Map<string, string[]>();
    const consumedBy = new Map<string, string[]>();
    for (const type of INDUSTRY_TYPES) {
      if (type.outputCargoId) {
        const list = producedBy.get(type.outputCargoId) ?? [];
        list.push(type.id);
        producedBy.set(type.outputCargoId, list);
      }
      if (type.inputCargoId) {
        const list = consumedBy.get(type.inputCargoId) ?? [];
        list.push(type.id);
        consumedBy.set(type.inputCargoId, list);
      }
    }
    for (const cargo of CARGO_TYPES) {
      const catalogCargo = getCargo(cargo.id);
      expect(catalogCargo.name).toBe(cargo.name);
      expect(catalogCargo.description).toBe(cargo.description);
      expect(catalogCargo.payRatePerUnitPerTile).toBe(cargo.payRatePerUnitPerTile);
      expect(catalogCargo.color).toBe(cargo.color);
      const produced = producedBy.get(cargo.id) ?? [];
      const consumed = consumedBy.get(cargo.id) ?? [];
      expect(produced.length + consumed.length).toBeGreaterThan(0);
    }
    for (const cargoId of [
      'grain',
      'flour',
      'bread',
      'logs',
      'planks',
      'furniture',
      'milk',
      'iron_ore',
      'steel',
      'crude_oil',
      'fuel',
      'coal',
      'medicine',
    ]) {
      expect(producedBy.get(cargoId)?.length ?? 0).toBeGreaterThan(0);
      expect(consumedBy.get(cargoId)?.length ?? 0).toBeGreaterThan(0);
    }
    expect(producedBy.get('mail')).toEqual(['post_office']);
    expect(consumedBy.get('parcels')).toEqual(['sorting_hub']);
    expect(consumedBy.get('chemicals')).toEqual(['chemical_plant']);
  });
});

describe('CRG-019 placement hints', () => {
  test('placementHintFor reads the catalog landscape and near-water flags', () => {
    for (const def of INDUSTRY_CATALOG) {
      const hint = placementHintFor(def.id);
      expect(hint.landscape).toBe(def.placement.landscape);
      expect(hint.minTownDistance).toBe(def.placement.minTownDistance);
      expect(hint.nearWater).toBe(def.placement.nearWater);
      expect(hint.minPadHeight).toBe(def.placement.landscape === 'hills' ? 2 : 1);
    }
    for (const id of ['quarry', 'mine', 'coal_mine']) {
      const hint = placementHintFor(id);
      expect(hint.landscape).toBe('hills');
      expect(hint.minPadHeight).toBe(2);
      expect(hint.nearWater).toBe(false);
    }
    for (const id of ['oil_well', 'refinery', 'power_plant', 'chemical_plant']) {
      const hint = placementHintFor(id);
      expect(hint.nearWater).toBe(true);
      expect(hint.minPadHeight).toBe(1);
    }
    expect(placementHintFor('farm')).toMatchObject({
      landscape: 'flat',
      minPadHeight: 1,
      nearWater: false,
    });
    expect(placementHintFor('logging_camp').landscape).toBe('forest');
    expect(placementHintFor('bakery')).toMatchObject({ landscape: 'town', minTownDistance: 0 });
    expect(() => placementHintFor('not_an_industry')).toThrow();
  });

  test('footprint helpers and checkPlacementHint enforce one pad height and water sides', () => {
    const size = 10;
    const heights = new Array<number>(size * size).fill(1);
    heights[2 * size + 6] = 0; // water at (6, 2)
    const tile = (x: number, y: number): TileCoord => ({ x, y });

    expect(footprintPadHeight(heights, size, [tile(1, 1), tile(2, 1)])).toBe(1);
    heights[1 * size + 2] = 2; // step at (2, 1)
    expect(footprintPadHeight(heights, size, [tile(1, 1), tile(2, 1)])).toBe(-1);
    heights[1 * size + 2] = 1;
    expect(footprintPadHeight(heights, size, [tile(5, 2), tile(6, 2)])).toBe(-1); // water tile
    expect(footprintPadHeight(heights, size, [tile(-1, 2)])).toBe(-1); // out of bounds
    expect(footprintPadHeight(heights, size, [])).toBe(-1);

    expect(footprintTouchesWater(heights, size, [tile(5, 2)])).toBe(true); // side neighbor (6, 2)
    expect(footprintTouchesWater(heights, size, [tile(4, 2)])).toBe(false);
    expect(footprintTouchesWater(heights, size, [tile(5, 3)])).toBe(false); // diagonal only
    expect(footprintTouchesWater(heights, size, [tile(5, 1)])).toBe(false); // diagonal only

    const flatHint = placementHintFor('farm');
    const hillsHint = placementHintFor('quarry');
    const waterHint = placementHintFor('refinery');
    const land = [tile(1, 1), tile(2, 1)];
    expect(checkPlacementHint(flatHint, heights, size, land)).toBe(true);
    expect(checkPlacementHint(hillsHint, heights, size, land)).toBe(false);

    const hillPatch = heights.slice();
    hillPatch[1 * size + 1] = 2;
    hillPatch[1 * size + 2] = 2;
    expect(checkPlacementHint(hillsHint, hillPatch, size, land)).toBe(true);
    expect(checkPlacementHint(hillsHint, hillPatch, size, [tile(1, 1), tile(2, 1), tile(2, 2)])).toBe(
      false,
    );

    expect(checkPlacementHint(waterHint, heights, size, land)).toBe(false);
    expect(checkPlacementHint(waterHint, heights, size, [tile(5, 2)])).toBe(true);
    expect(meetsPlacementHint('refinery', heights, size, [tile(5, 2)])).toBe(true);
    expect(meetsPlacementHint('refinery', heights, size, land)).toBe(false);
    expect(meetsPlacementHint('quarry', hillPatch, size, land)).toBe(true);
    expect(meetsPlacementHint('farm', heights, size, [tile(5, 2)])).toBe(true);
  });
});

describe('CRG-019 generator placement', () => {
  test('places all 24 live industries on 20 seeds and satisfies hills and near-water hints', () => {
    for (const seed of SEEDS) {
      const sim = Simulation.newGame(seed);
      const { industries, towns, heights, mapSize: size, roads } = sim.state;
      expect(industries.length).toBe(24);
      expect(industries.length).toBe(INDUSTRY_TYPES.length);

      const counts = new Map<string, number>();
      for (const ind of industries) counts.set(ind.typeId, (counts.get(ind.typeId) ?? 0) + 1);
      for (const type of INDUSTRY_TYPES) expect(counts.get(type.id)).toBe(1);

      const occupied = new Set<string>();
      for (const ind of industries) {
        const type = getIndustryType(ind.typeId);
        expect(ind.tiles).toHaveLength(type.footprint.length);
        expect(ind.tiles.some((t) => t.x === ind.tile.x && t.y === ind.tile.y)).toBe(true);
        const actualKeys = ind.tiles.map((t) => tileKey(t.x, t.y));
        expect(new Set(actualKeys).size).toBe(ind.tiles.length);
        expect(actualKeys.slice().sort()).toEqual(rotatedFootprint(type, ind.tile, ind.rotation));

        const pad = footprintPadHeight(heights, size, ind.tiles);
        expect(pad).toBeGreaterThan(0);
        expect(pad).toBe(heights[ind.tile.y * size + ind.tile.x]);
        for (const t of ind.tiles) {
          expect(sim.inBounds(t.x, t.y)).toBe(true);
          const idx = t.y * size + t.x;
          expect(heights[idx]).toBe(pad);
          expect(roads[idx]).toBe(false);
          const key = tileKey(t.x, t.y);
          expect(occupied.has(key)).toBe(false);
          occupied.add(key);
          expect(sim.townBuildingAt(t.x, t.y)).toBeNull();
        }

        const hint = placementHintFor(ind.typeId);
        if (hint.minPadHeight > 1 || hint.nearWater) {
          expect(meetsPlacementHint(ind.typeId, heights, size, ind.tiles)).toBe(true);
          if (hint.minPadHeight > 1) expect(pad).toBeGreaterThan(1);
          if (hint.nearWater) expect(footprintTouchesWater(heights, size, ind.tiles)).toBe(true);
        }
      }

      // Town buildings never overlap an industry footprint tile.
      for (const town of towns) {
        for (const building of town.buildings) {
          expect(occupied.has(tileKey(building.tile.x, building.tile.y))).toBe(false);
        }
      }
    }

    // Placement is deterministic per seed, and generateIndustries alone matches the game state.
    for (const seed of [SEEDS[0], SEEDS[7], SEEDS[19]]) {
      const a = Simulation.newGame(seed).state;
      const b = Simulation.newGame(seed).state;
      expect(b.industries).toEqual(a.industries);
      expect(b.towns).toEqual(a.towns);
      const heights = generateHeights(a.mapSize, seed);
      expect(generateIndustries(heights, a.mapSize, seed)).toEqual(a.industries);
    }
  });

  test('falls back without dropping industries when hints cannot be met', () => {
    const size = SETTINGS.mapSize;
    const flat = new Array<number>(size * size).fill(1);
    const flatA = generateIndustries(flat, size, 77);
    const flatB = generateIndustries(flat, size, 77);
    expect(flatA.length).toBe(24);
    expect(flatA.map((ind) => ind.typeId)).toEqual(INDUSTRY_TYPES.map((type) => type.id));
    expect(flatB).toEqual(flatA);

    const occupied = new Set<string>();
    for (const ind of flatA) {
      const type = getIndustryType(ind.typeId);
      expect(ind.tiles).toHaveLength(type.footprint.length);
      expect(footprintPadHeight(flat, size, ind.tiles)).toBe(1);
      expect(ind.tiles.map((t) => tileKey(t.x, t.y)).sort()).toEqual(
        rotatedFootprint(type, ind.tile, ind.rotation),
      );
      for (const t of ind.tiles) {
        const key = tileKey(t.x, t.y);
        expect(occupied.has(key)).toBe(false);
        occupied.add(key);
      }
      const hint = placementHintFor(ind.typeId);
      if (hint.minPadHeight > 1 || hint.nearWater) {
        // No hills and no water exist on this flat map, so the hint cannot hold.
        expect(meetsPlacementHint(ind.typeId, flat, size, ind.tiles)).toBe(false);
      }
    }

    // A map with hills but no water steers hills types onto hills and falls back for near-water types.
    const hillsOnly = new Array<number>(size * size).fill(1);
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 50; x++) hillsOnly[y * size + x] = 2;
    }
    const hillMap = generateIndustries(hillsOnly, size, 88);
    expect(hillMap.length).toBe(24);
    expect(hillMap.map((ind) => ind.typeId)).toEqual(INDUSTRY_TYPES.map((type) => type.id));
    const placedByType = new Map(hillMap.map((ind) => [ind.typeId, ind]));
    for (const id of ['quarry', 'mine', 'coal_mine']) {
      const ind = placedByType.get(id) as IndustryState;
      expect(footprintPadHeight(hillsOnly, size, ind.tiles)).toBe(2);
      expect(meetsPlacementHint(id, hillsOnly, size, ind.tiles)).toBe(true);
    }
    for (const id of ['oil_well', 'refinery', 'power_plant', 'chemical_plant']) {
      const ind = placedByType.get(id) as IndustryState;
      expect(meetsPlacementHint(id, hillsOnly, size, ind.tiles)).toBe(false);
    }
    const occupiedHillMap = new Set<string>();
    for (const ind of hillMap) {
      expect(footprintPadHeight(hillsOnly, size, ind.tiles)).toBeGreaterThan(0);
      for (const t of ind.tiles) {
        const key = tileKey(t.x, t.y);
        expect(occupiedHillMap.has(key)).toBe(false);
        occupiedHillMap.add(key);
      }
    }
  });
});

describe('CRG-019 save compatibility', () => {
  test('existing v7 saves and new-game states with new cargo and industry ids validate', () => {
    expect(SAVE_VERSION).toBe(13);
    const sim = Simulation.newGame(BEHAVIOUR_SEED);
    const fresh = sim.state;
    expect(fresh.version).toBe(13);
    expect(fresh.industries.length).toBe(24);
    expect(fresh.industries.some((ind) => ind.typeId === 'sorting_hub')).toBe(true);
    expect(fresh.industries.some((ind) => ind.typeId === 'refinery')).toBe(true);
    expect(validateGameState(fresh)).not.toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(fresh)))).not.toBeNull();

    // A v7 save from before the roster widening holds only the original eight industries.
    // Strip the v8 and v9 fields and mark version 7 so validation migrates through to v10.
    const legacyEight = new Set(FIRST_EIGHT_INDUSTRY_IDS);
    const legacy = JSON.parse(JSON.stringify(fresh));
    legacy.industries = legacy.industries.filter((ind: IndustryState) =>
      legacyEight.has(ind.typeId),
    );
    delete legacy.company;
    delete legacy.vehicles;
    delete legacy.routes;
    delete legacy.groups;
    delete legacy.unlocks;
    delete legacy.ledger;
    legacy.version = 7;
    expect(legacy.version).toBe(7);
    expect(legacy.industries.length).toBe(8);
    expect(legacy.industries.every((ind: IndustryState) => legacyEight.has(ind.typeId))).toBe(
      true,
    );
    const legacyChecked = validateGameState(legacy);
    expect(legacyChecked).not.toBeNull();
    if (legacyChecked) {
      expect(legacyChecked.version).toBe(SAVE_VERSION);
      expect(legacyChecked.industries.length).toBe(8);
    }

    // Invalid ids and mismatched footprints are still rejected.
    const badIndustry = JSON.parse(JSON.stringify(fresh));
    badIndustry.industries[0].typeId = 'not_an_industry';
    expect(validateGameState(badIndustry)).toBeNull();

    const badFootprint = JSON.parse(JSON.stringify(fresh));
    const hub = badFootprint.industries.find(
      (ind: IndustryState) => ind.typeId === 'sorting_hub',
    );
    expect(hub).toBeDefined();
    if (hub) {
      hub.tiles[1] = { x: hub.tile.x, y: hub.tile.y };
      expect(validateGameState(badFootprint)).toBeNull();
    }

    // A real played state hauls the new parcels cargo to a sorting hub and validates as v10.
    const played = Simulation.newGame(BEHAVIOUR_SEED);
    const hubIndustry = played.state.industries.find(
      (ind) => ind.typeId === 'sorting_hub',
    ) as IndustryState;
    const stop = setupStop(played, hubIndustry);
    stop.truck.cargo = { typeId: 'parcels', amount: 2 };
    expect(validateGameState(JSON.parse(JSON.stringify(played.state)))).not.toBeNull();
    expect(played.addOrderAt(stop.stationTile.x, stop.stationTile.y).ok).toBe(true);
    const parcelsPayment = deliveryPayment('parcels', 2);
    expect(stop.truck.trips).toBe(1);
    expect(stop.truck.incomeTotal).toBe(parcelsPayment);
    expect(stop.truck.cargo).toBeNull();
    expect(validateGameState(JSON.parse(JSON.stringify(played.state)))).not.toBeNull();

    const badCargo = JSON.parse(JSON.stringify(played.state));
    badCargo.truck.cargo = { typeId: 'not_a_cargo', amount: 1 };
    expect(validateGameState(badCargo)).toBeNull();
  });
});

describe('CRG-019 new content in the running simulation', () => {
  test('new producers, processors and consumers produce, haul, unload and pay at live prices', () => {
    // Producer: dairy fills its stop with milk and loads it into a truck.
    const dairySim = Simulation.newGame(BEHAVIOUR_SEED);
    const dairy = dairySim.state.industries.find((ind) => ind.typeId === 'dairy') as IndustryState;
    const dairyStop = setupStop(dairySim, dairy);
    dairySim.tick();
    expect(dairyStop.station.waiting).toBeGreaterThan(0);
    expect(dairySim.addOrderAt(dairyStop.stationTile.x, dairyStop.stationTile.y).ok).toBe(true);
    expect(dairyStop.truck.cargo?.typeId).toBe('milk');
    expect(dairyStop.truck.cargo?.amount ?? 0).toBeGreaterThan(0);
    expect(dairyStop.truck.trips).toBe(0);
    expect(dairySim.state.money).toBeGreaterThan(0);

    // Producer: post office fills its stop with mail.
    const postSim = Simulation.newGame(BEHAVIOUR_SEED);
    const postOffice = postSim.state.industries.find(
      (ind) => ind.typeId === 'post_office',
    ) as IndustryState;
    const postStop = setupStop(postSim, postOffice);
    postSim.tick();
    expect(postStop.station.waiting).toBeGreaterThan(0);
    expect(postSim.addOrderAt(postStop.stationTile.x, postStop.stationTile.y).ok).toBe(true);
    expect(postStop.truck.cargo?.typeId).toBe('mail');
    expect(postStop.truck.cargo?.amount ?? 0).toBeGreaterThan(0);

    // Consumer: cold store buys milk at the live milk price.
    const coldSim = Simulation.newGame(BEHAVIOUR_SEED);
    const coldStore = coldSim.state.industries.find(
      (ind) => ind.typeId === 'cold_store',
    ) as IndustryState;
    const coldStop = setupStop(coldSim, coldStore);
    coldStop.truck.cargo = { typeId: 'milk', amount: 2 };
    const coldMoney = coldSim.state.money;
    expect(coldSim.addOrderAt(coldStop.stationTile.x, coldStop.stationTile.y).ok).toBe(true);
    expect(coldStop.truck.trips).toBe(1);
    expect(coldStop.truck.incomeTotal).toBe(deliveryPayment('milk', 2));
    expect(coldSim.state.money).toBe(coldMoney + deliveryPayment('milk', 2));
    expect(coldStop.truck.cargo).toBeNull();

    // Processor: chemical plant turns delivered chemicals into medicine, then loads medicine.
    const chemSim = Simulation.newGame(BEHAVIOUR_SEED);
    const plant = chemSim.state.industries.find(
      (ind) => ind.typeId === 'chemical_plant',
    ) as IndustryState;
    const chemStop = setupStop(chemSim, plant);
    const plantType = getIndustryType('chemical_plant');
    plant.inputStock = plantType.inputCap - 1;
    plant.stock = 1;
    chemSim.tick();
    const chemInputBefore = plant.inputStock;
    chemStop.truck.cargo = { typeId: 'chemicals', amount: 1 };
    const chemMoney = chemSim.state.money;
    expect(chemSim.addOrderAt(chemStop.stationTile.x, chemStop.stationTile.y).ok).toBe(true);
    expect(chemStop.truck.trips).toBe(1);
    expect(chemStop.truck.incomeTotal).toBe(deliveryPayment('chemicals', 1));
    expect(chemSim.state.money).toBe(chemMoney + deliveryPayment('chemicals', 1));
    expect(plant.inputStock).toBeCloseTo(chemInputBefore + 1, 9);
    expect(chemStop.truck.cargo?.typeId).toBe('medicine');
    expect(chemStop.truck.cargo?.amount ?? 0).toBeGreaterThan(0);

    // Processor: refinery takes crude oil and loads fuel.
    const refSim = Simulation.newGame(BEHAVIOUR_SEED);
    const refinery = refSim.state.industries.find(
      (ind) => ind.typeId === 'refinery',
    ) as IndustryState;
    const refStop = setupStop(refSim, refinery);
    const refineryType = getIndustryType('refinery');
    refinery.inputStock = refineryType.inputCap - 1;
    refinery.stock = 1;
    refSim.tick();
    refStop.truck.cargo = { typeId: 'crude_oil', amount: 1 };
    const refMoney = refSim.state.money;
    expect(refSim.addOrderAt(refStop.stationTile.x, refStop.stationTile.y).ok).toBe(true);
    expect(refStop.truck.trips).toBe(1);
    expect(refStop.truck.incomeTotal).toBe(deliveryPayment('crude_oil', 1));
    expect(refSim.state.money).toBe(refMoney + deliveryPayment('crude_oil', 1));
    expect(refStop.truck.cargo?.typeId).toBe('fuel');
    expect(refStop.truck.cargo?.amount ?? 0).toBeGreaterThan(0);

    // Producer: quarry loads stone, the cargo steel mills use in their recipe.
    const quarrySim = Simulation.newGame(BEHAVIOUR_SEED);
    const quarry = quarrySim.state.industries.find(
      (ind) => ind.typeId === 'quarry',
    ) as IndustryState;
    const quarryStop = setupStop(quarrySim, quarry);
    quarrySim.tick();
    expect(quarryStop.station.waiting).toBeGreaterThan(0);
    expect(quarrySim.addOrderAt(quarryStop.stationTile.x, quarryStop.stationTile.y).ok).toBe(true);
    expect(quarryStop.truck.cargo?.typeId).toBe('stone');
    expect(quarryStop.truck.cargo?.amount ?? 0).toBeGreaterThan(0);
  });
});
